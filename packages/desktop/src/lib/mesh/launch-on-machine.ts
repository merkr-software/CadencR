import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  deleteFeature,
  getListProjectsQueryOptions,
  getLaunchOrigin,
  getPortableSettings,
  type PlacementSummary,
  type Project,
} from "@/api/generated";
import {
  closeFeatureSession,
  removeFeatureFromCachedLists,
} from "@/components/project-feature-navigation";
import { apiErrorMessage, isNotFound } from "@/lib/api-errors";
import { invalidateFeatureLists } from "@/lib/featureUpdated";
import { translateUi } from "@/lib/i18n/ui";
import { forgetFeatureProject } from "@/lib/plugin-tabs/feature-projects";
import { cloneErrorHint, cloneErrorTitle, genericCloneError } from "@/lib/project-clone";
import type { ResolvedWorktreeChoice } from "@/lib/worktree-mode";
import type { RuntimeSelection } from "@/shared/models";
import { clearLaunch, setLaunchStart, useLaunchMachineStore } from "@/stores/launch-machine-store";
import { forgetLaunchKey, launchKeyFor } from "./launch-keys";
import { useMachineRegistryStore } from "@/stores/machine-registry-store";
import { remoteSessionId } from "@/stores/ws-session-targets";
import type { PromptAttachmentPayload } from "@/types/agent-types";
import { cancelMachineClone, setMachineFeatureSetting } from "./machine-api";
import { keepPlacementSummary } from "./placement";
import { getMachineClient, refreshMachineSnapshot } from "./machine-registry";
import {
  stashFirstPrompt,
  settleFirstPrompt,
  type FirstPromptSettings,
} from "./pending-first-prompt";
import { discardLaunch } from "./remote-create";
import {
  abortableWait,
  isAbort,
  remoteLaunchSetup,
  requestFailedError,
  startOnMachine,
  StartOnMachineError,
  type StartPhase,
} from "./start-on-machine";

/** How long a new conversation may take to appear in its machine's lists. */
const OPEN_TIMEOUT_MS = 10_000;

/** The composer's first prompt, as it sends it locally. */
export interface FirstPromptPayload {
  text: string;
  attachments?: PromptAttachmentPayload[];
  choice: ResolvedWorktreeChoice;
  selection: RuntimeSelection | null;
  settings: FirstPromptSettings;
}

export interface LaunchContext {
  /** This machine's (or the serving machine's) new, empty conversation. */
  featureId: number;
  projectId: number;
  queryClient: QueryClient;
  /** Open the conversation on its machine (`/machines/$machineId/conversations/$uuid`). */
  open: (nodeId: string, uuid: string) => Promise<void>;
  /** Auto chose the machine: kept on the conversation there. */
  placement?: PlacementSummary;
}

const controllers = new Map<number, AbortController>();

/**
 * Start the conversation on the machine picked in its composer, then open it
 * there and drop this machine's empty one. Rejects (the composer keeps the
 * draft) when it fails, the failure shown in the composer until retried.
 */
export async function launchOnMachine(
  nodeId: string,
  payload: FirstPromptPayload,
  context: LaunchContext,
): Promise<void> {
  const { featureId } = context;
  const machineName = useMachineRegistryStore.getState().machines[nodeId]?.name ?? nodeId;
  const controller = new AbortController();
  const report = (phase: StartPhase): void => {
    const current = useLaunchMachineStore.getState().starts[featureId];
    const cancelling = current?.status === "running" && current.cancelling;
    // Cancel asked while the clone was ending: what follows it is abandoned too.
    if (cancelling && phase.kind !== "cloning") controller.abort();
    setLaunchStart(featureId, { status: "running", nodeId, machineName, phase, cancelling });
  };
  controllers.set(featureId, controller);
  let project: Project | undefined;
  try {
    report({ kind: "finding" });
    project = await localProject(context.queryClient, context.projectId);
    const client = getMachineClient(nodeId);
    if (!client) throw unreachableError();
    const setup = remoteLaunchSetup(payload.choice);
    const deps = {
      client,
      exportSettings: getPortableSettings,
      readOrigin: getLaunchOrigin,
      wait: abortableWait,
    };
    const destination = { via: "machine", nodeId } as const;
    const launchKey = launchKeyFor(featureId, destination, JSON.stringify(setup));
    const started = await startOnMachine(
      { project, setup, launchKey },
      deps,
      report,
      controller.signal,
    );
    if (context.placement) {
      // Beside the wait below: opening the conversation never waits on it.
      void keepPlacementSummary(
        (key, value) => setMachineFeatureSetting(client, started.featureId, key, value),
        context.placement,
        translateUi("mesh.placement.notKept", "{{machine}} did not keep why Auto chose it", {
          machine: machineName,
        }),
      );
    }
    const sessionId = remoteSessionId(nodeId, started.featureId);
    stashFirstPrompt(sessionId, {
      messageUuid: crypto.randomUUID(),
      text: payload.text,
      options: { attachments: payload.attachments, branchSetup: setup.branchSetup },
      selection: payload.selection,
      settings: payload.settings,
    });
    report({ kind: "opening" });
    try {
      await waitForConversation(nodeId, started.uuid, controller.signal);
    } catch (error) {
      settleFirstPrompt(sessionId);
      // Every client there was told about it: one may use it already. A slow
      // list keeps it (sending again finds it by its key); a cancel removes it
      // only while nobody sent a prompt in it.
      if (isAbort(error)) await discardLaunch(client, launchKey);
      throw error;
    }
    clearLaunch(featureId);
    forgetLaunchKey(featureId, destination);
    await context.open(nodeId, started.uuid);
    await dropLocalPlaceholder(context);
  } catch (error) {
    recordFailure(featureId, nodeId, machineName, project, error);
    throw error;
  } finally {
    if (controllers.get(featureId) === controller) controllers.delete(featureId);
  }
}

function recordFailure(
  featureId: number,
  nodeId: string,
  machineName: string,
  project: Project | undefined,
  error: unknown,
): void {
  if (isAbort(error)) {
    setLaunchStart(featureId, null);
    return;
  }
  const failure = error instanceof StartOnMachineError ? error : requestFailedError(error);
  const host = project?.origin_identity?.split("/")[0] ?? "";
  setLaunchStart(featureId, {
    status: "failed",
    nodeId,
    machineName,
    error: failure.error,
    // A clone failed over there: its hints speak of "this machine", so the title names it.
    text: failure.text ?? {
      title: translateUi("mesh.start.failedOn", "{{machine}}: {{title}}", {
        machine: machineName,
        title: cloneErrorTitle(failure.error),
      }),
      hint: cloneErrorHint(failure.error, host),
    },
    host,
  });
}

/**
 * Stop a start: a running clone is cancelled on its machine (the job reports
 * it stopped, which ends the start); any other step is abandoned here. When
 * the machine does not take the cancel, the start is abandoned here and the
 * clone may still finish there.
 */
export async function cancelLaunch(featureId: number): Promise<void> {
  const start = useLaunchMachineStore.getState().starts[featureId];
  if (start?.status !== "running") return;
  const client = getMachineClient(start.nodeId);
  if (start.phase.kind !== "cloning" || !client) {
    controllers.get(featureId)?.abort();
    return;
  }
  setLaunchStart(featureId, { ...start, cancelling: true });
  try {
    await cancelMachineClone(client, start.phase.job.job_id);
  } catch (error) {
    // Only a start still cloning is abandoned; one that moved on or ended stays as it is.
    const current = useLaunchMachineStore.getState().starts[featureId];
    if (current?.status !== "running" || current.phase.kind !== "cloning") return;
    controllers.get(featureId)?.abort();
    toast.error(
      apiErrorMessage(
        error,
        translateUi(
          "mesh.start.cancelNotTaken",
          "The clone was not stopped on {{machine}}: it may still finish there",
          { machine: start.machineName },
        ),
      ),
    );
  }
}

async function localProject(queryClient: QueryClient, projectId: number): Promise<Project> {
  const projects = await queryClient.fetchQuery(getListProjectsQueryOptions());
  const project = projects.find((candidate) => candidate.id === projectId);
  if (!project) {
    throw new Error(translateUi("mesh.start.projectMissing", "This project is no longer here."));
  }
  return project;
}

function unreachableError(): StartOnMachineError {
  return new StartOnMachineError(genericCloneError(null), {
    title: translateUi("mesh.start.error.unreachable", "This machine cannot be reached now"),
    hint: translateUi(
      "mesh.start.hint.unreachable",
      "Wait until it is online again, or pick another machine.",
    ),
  });
}

/** Resolve once the machine lists the new conversation (it opens on that list); reject when it does not in time. */
function waitForConversation(nodeId: string, uuid: string, signal: AbortSignal): Promise<void> {
  const listed = (): boolean =>
    useMachineRegistryStore
      .getState()
      .snapshots[nodeId]?.features.some((feature) => feature.uuid === uuid) ?? false;
  if (signal.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
  refreshMachineSnapshot(nodeId);
  if (listed()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const finish = (): void => {
      clearTimeout(timer);
      unsubscribe();
      signal.removeEventListener("abort", onAbort);
    };
    const timer = setTimeout(() => {
      finish();
      reject(openTimeoutError());
    }, OPEN_TIMEOUT_MS);
    const unsubscribe = useMachineRegistryStore.subscribe(() => {
      if (!listed()) return;
      finish();
      resolve();
    });
    const onAbort = (): void => {
      finish();
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function openTimeoutError(): StartOnMachineError {
  return new StartOnMachineError(genericCloneError(null), {
    title: translateUi(
      "mesh.start.error.openTimeout",
      "The conversation was created there but did not show up in time",
    ),
    hint: translateUi(
      "mesh.start.hint.openTimeoutKept",
      "It stays on that machine. Send again to open it, or open it from that machine's conversations.",
    ),
  });
}

/**
 * The empty conversation the composer was in: its conversation now runs on
 * the other machine, so this one goes (it never ran a turn). Already gone is fine.
 */
export async function dropLocalPlaceholder({
  featureId,
  projectId,
  queryClient,
}: Pick<LaunchContext, "featureId" | "projectId" | "queryClient">): Promise<void> {
  try {
    await deleteFeature(featureId);
  } catch (error) {
    if (!isNotFound(error)) {
      toast.error(
        apiErrorMessage(
          error,
          translateUi(
            "mesh.start.placeholderDeleteFailed",
            "The conversation started on the other machine, but its empty copy here could not be removed",
          ),
        ),
      );
      return;
    }
  }
  removeFeatureFromCachedLists(queryClient, featureId);
  closeFeatureSession(featureId);
  forgetFeatureProject(featureId);
  void invalidateFeatureLists(queryClient, projectId);
}
