import { useCallback, useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCheckoutBranch, useSetFeatureSetting } from "@/api/generated";
import {
  claudeProfileForPrompt,
  launchProfileForPrompt,
  type useSessionControls,
  type useSessionFeatureData,
} from "@/components/WebSocketSessionFeatureBlockHooks";
import {
  firstPromptBranchSetup,
  FolderChoiceRequiredError,
  requirePromptPlacement,
  skipPendingWorktree,
} from "@/components/worktree-send-helpers";
import { useLatestRef } from "@/hooks/useLatestRef";
import { useLaunchOnMachine } from "@/hooks/useLaunchOnMachine";
import { holdsOnlyErrors, isNewConversation } from "@/hooks/ws-session-snapshot";
import { toastError } from "@/lib/api-errors";
import { compactionSendRefusal } from "@/lib/compaction-send-guard";
import { useUiTranslation } from "@/lib/i18n/ui";
import {
  endLaunchPlan,
  planLaunch,
  registerLaunchPlanner,
  sharedLaunchPlan,
  type LaunchPlan,
} from "@/lib/mesh/launch-plan";
import { whileSending } from "@/lib/provisional/leave";
import { isKnownProvisional } from "@/lib/provisional/queries";
import { isCompactActionPrompt } from "@/lib/provider-host-capabilities";
import { resolveLaunchWorktreeChoice, resolveWorktreeChoice } from "@/lib/worktree-mode";
import type { PromptDispatchOptions } from "@/lib/ws-envelope";
import { useWsSessionStore } from "@/stores/ws-session-store";
import type { PromptAttachmentPayload } from "@/types/agent-types";

interface AgentSendArgs {
  sessionId: string;
  featureId: number;
  projectId: number;
  data: ReturnType<typeof useSessionFeatureData>;
  controls: ReturnType<typeof useSessionControls>;
}

type AgentSend = (
  text: string,
  attachments?: PromptAttachmentPayload[],
  claudeProfile?: string,
  options?: Pick<PromptDispatchOptions, "source" | "messageUuid">,
) => Promise<void>;

/** Read at send time: the workspace does not subscribe to the transcript. */
function isFirstPromptOf(
  client: QueryClient,
  { sessionId, featureId }: Pick<AgentSendArgs, "sessionId" | "featureId">,
): boolean {
  const entry = useWsSessionStore.getState().sessions[sessionId];
  if (holdsOnlyErrors(entry) && isKnownProvisional(client, featureId)) return true;
  return isNewConversation(entry?.blocks.length ?? 0, entry?.historyLoadFailure != null);
}

/**
 * Where this conversation's next send runs: only a first prompt may start
 * elsewhere. Registered for the composer, so a skill wizard writes its
 * `--machine` flag for the machine that will run it (`sharedLaunchPlan`).
 */
function useLaunchPlanner(latest: { readonly current: AgentSendArgs }): () => Promise<LaunchPlan> {
  const queryClient = useQueryClient();
  const sessionId = latest.current.sessionId;
  const planner = useCallback((): Promise<LaunchPlan> => {
    const { featureId, projectId, controls } = latest.current;
    if (!isFirstPromptOf(queryClient, latest.current)) return Promise.resolve({ kind: "here" });
    return planLaunch(queryClient, {
      featureId,
      projectId,
      selection: controls.ws.currentSelection,
    });
  }, [latest, queryClient]);
  useEffect(() => registerLaunchPlanner(sessionId, planner), [planner, sessionId]);
  return planner;
}

/** A folder without Git, worked in directly: no worktree was ever made for it. */
function isPlainProjectFolder({ git, worktreePath, session }: AgentSendArgs["data"]): boolean {
  return git.hasGit === false && !worktreePath && !session.worktreePath;
}

/**
 * Awaiting delivery keeps the composer pending while the session
 * initializes; a rejection hands the text back to the composer.
 */
async function deliverHere(
  controls: AgentSendArgs["controls"],
  text: string,
  attachments: PromptAttachmentPayload[] | undefined,
  prompt: {
    branchSetup: PromptDispatchOptions["branchSetup"];
    claudeProfile: string | undefined;
    options: Pick<PromptDispatchOptions, "source" | "messageUuid"> | undefined;
    /** Runs right before delivery: the folder's unfinished worktree choice, retired. */
    beforeDelivery: (() => Promise<void>) | undefined;
    notSent: string;
    featureId: number;
    /** A first prompt's: the project this composer shows. */
    projectId: number | undefined;
  },
): Promise<void> {
  const { options } = prompt;
  try {
    const refusal = compactionSendRefusal(controls.ws.isCompacting, {
      attachments,
      source: options?.source,
    });
    if (refusal) throw refusal;
    await prompt.beforeDelivery?.();
    await controls.ws.deliverPrompt(text, {
      attachments,
      branchSetup: prompt.branchSetup,
      claudeProfile: prompt.claudeProfile,
      source: options?.source,
      messageUuid: options?.messageUuid,
      projectId: prompt.projectId,
    });
  } catch (error) {
    // Widgets and the folder choice already explain the interruption inline.
    if (!options?.source && !(error instanceof FolderChoiceRequiredError)) {
      toastError(error, prompt.notSent, { featureId: prompt.featureId });
    }
    throw error;
  }
}

/** The conversation composer's send: a first prompt may start on another machine first. */
export function useAgentSendHandler(args: AgentSendArgs): AgentSend {
  const { t } = useUiTranslation();
  const { featureId, projectId } = args;
  const queryClient = useQueryClient();
  const setFeatureSetting = useSetFeatureSetting().mutateAsync;
  const checkoutMutateAsync = useCheckoutBranch().mutateAsync;
  const launchElsewhere = useLaunchOnMachine(featureId, projectId);
  // Read at send time: depending on `controls.ws` would rebuild this handler,
  // and so the composer's context, whenever a session setting changes.
  const latest = useLatestRef(args);
  const planner = useLaunchPlanner(latest);
  const sendOnce = useCallback<AgentSend>(
    async (text, attachments, claudeProfile, options) => {
      const { data, controls, sessionId } = latest.current;
      if (text.trim() === "/clear") {
        controls.ws.clearSession();
        return;
      }
      if (isCompactActionPrompt(text, controls.compactAction)) {
        controls.ws.compactSession();
        return;
      }
      const isFirstPrompt = isFirstPromptOf(queryClient, latest.current);
      const worktree = {
        mode: controls.worktreeMode,
        selectedBranch: controls.selectedBranch,
        defaultBranch: data.git.branch,
      };
      // The composer picked another machine: the conversation starts there,
      // where the skill wizard (if any) already wrote its flags for.
      if (isFirstPrompt) {
        const plan = await (sharedLaunchPlan(sessionId) ?? planner());
        const { currentSelection: selection, permissionMode, accessMode } = controls.ws;
        const launched = await launchElsewhere(plan, {
          text,
          attachments,
          // Elsewhere, a pick equal to this checkout's branch still counts.
          choice: resolveLaunchWorktreeChoice(worktree),
          selection,
          settings: {
            permissionMode,
            accessMode,
            thinkingEffort: controls.ws.currentThinkingEffort,
            claudeProfile: launchProfileForPrompt(controls, claudeProfile),
            fastMode: controls.ws.fastMode,
          },
        });
        if (launched) return;
      }
      // It runs here: this project's folder decides where.
      requirePromptPlacement(data.git, isFirstPrompt, data.needsFolderChoice, {
        projectId,
        featureId,
      });
      // First-prompt branch provisioning, done by the backend. `null`: the checkout failed.
      const branchSetup =
        isFirstPrompt && data.git.branch
          ? await firstPromptBranchSetup({
              choice: resolveWorktreeChoice(worktree),
              projectId,
              featureId,
              queryClient,
              checkoutMutateAsync,
              setFeatureSetting,
            })
          : undefined;
      if (branchSetup === null) return;
      await deliverHere(controls, text, attachments, {
        branchSetup,
        claudeProfile: claudeProfile ?? claudeProfileForPrompt(controls),
        options,
        beforeDelivery: isPlainProjectFolder(data)
          ? () => skipPendingWorktree({ featureId, projectId, queryClient, setFeatureSetting })
          : undefined,
        notSent: t("conversation.webSocketSessionAgentTab.messageNotSent", "Message not sent"),
        featureId,
        projectId: isFirstPrompt ? projectId : undefined,
      });
    },
    [
      checkoutMutateAsync,
      featureId,
      latest,
      launchElsewhere,
      planner,
      projectId,
      queryClient,
      setFeatureSetting,
      t,
    ],
  );
  return useCallback<AgentSend>(
    async (...send) => {
      try {
        await whileSending(latest.current.featureId, () => sendOnce(...send));
      } finally {
        // Sent or failed, the next send plans again.
        endLaunchPlan(latest.current.sessionId);
      }
    },
    [latest, sendOnce],
  );
}
