import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { keepPreviousData } from "@tanstack/react-query";
import { toast } from "sonner";

import {
  useGetPrCreation,
  useGetPrCreationForge,
  type PrCreateResponse,
  type PrCreationForge,
  type PrCreationPlan,
  type PrSummary,
} from "@/api/generated";
import { scopedToastDescription } from "@/components/ToastScope";
import { translateUi } from "@/lib/i18n/ui";
import { openPullRequestExternally } from "@/lib/pr-merge";
import {
  createPullRequest,
  dismissPullRequestError,
  draftText,
  forgetCreated,
  pullRequestDraftKey,
  selectPullRequestDraft,
  settleCreated,
  stopDrafting,
  usePullRequestDraftStore,
  type PullRequestDraft,
  type TextDrafting,
} from "@/stores/pull-request-draft-store";
import { selectGitDisplayStatus, useGitStatusStore } from "@/stores/useGitStatusStore";
import { proposalCreatedLabel, proposalExistsLabel } from "./pullRequestLabels";

/** Why the form cannot be sent as it stands; `null` when it can. */
type PullRequestBlock =
  | "same-branch"
  | "missing-target"
  | "nothing-to-propose"
  | "not-pushed"
  | "not-connected"
  | null;

export interface PullRequestForm {
  draftKey: string;
  draft: PullRequestDraft;
  /** The AI's work on these very commits and target, if it did any. */
  drafting: TextDrafting | null;
  /** The changes can be described: there are some, toward a known branch. */
  canRedraft: boolean;
  title: string;
  body: string;
  plan: PrCreationPlan | undefined;
  planError: unknown;
  /** The plan on screen is another target's, while the picked one is read. */
  planPending: boolean;
  forge: PrCreationForge | undefined;
  /** The branch's open pull request, instead of which none is created. */
  existing: PrSummary | null;
  forgeError: unknown;
  block: PullRequestBlock;
  canSubmit: boolean;
  submit: () => void;
  redraft: () => void;
  retry: () => void;
}

function blockOf(
  plan: PrCreationPlan | undefined,
  forge: PrCreationForge | undefined,
): PullRequestBlock {
  if (!plan) return null;
  if (plan.target_branch === plan.head_branch) return "same-branch";
  if (!plan.target_branches.includes(plan.target_branch)) return "missing-target";
  if (plan.commit_count === 0) return "nothing-to-propose";
  if (forge?.setup_required) return "not-connected";
  return plan.push_state === "pushed" ? null : "not-pushed";
}

/** What a commit, a push or a checkout moves, so the form is read again. */
function useCheckoutSignature(featureId: number): string {
  return useGitStatusStore((state) => {
    const status = selectGitDisplayStatus(featureId)(state);
    if (!status) return "";
    const { current_branch, head_sha, ahead_of_remote, behind_remote, ahead_of_target } = status;
    return [current_branch, head_sha, ahead_of_remote, behind_remote, ahead_of_target].join("|");
  });
}

/** The two readings behind the form: this machine's, and the forge's. */
function usePullRequestReadings(featureId: number, branch: string, target: string | null) {
  const plan = useGetPrCreation(
    { feature_id: featureId, target_branch: target ?? undefined },
    {
      query: {
        // Read again each time the dialog opens: a push or a commit happened since.
        refetchOnMount: "always",
        placeholderData: keepPreviousData,
        retry: false,
      },
    },
  );
  const forge = useGetPrCreationForge(
    { feature_id: featureId },
    { query: { refetchOnMount: "always", retry: false } },
  );
  const { refetch: refetchPlan } = plan;
  const { refetch: refetchForge } = forge;
  const signature = useCheckoutSignature(featureId);
  const readSignature = useRef(signature);
  useEffect(() => {
    if (readSignature.current === signature) return;
    readSignature.current = signature;
    void refetchPlan();
  }, [refetchPlan, signature]);
  const readBranch = useRef(branch);
  useEffect(() => {
    if (readBranch.current === branch) return;
    readBranch.current = branch;
    void refetchForge();
  }, [branch, refetchForge]);
  const retry = useCallback((): void => {
    void refetchPlan();
    void refetchForge();
  }, [refetchForge, refetchPlan]);
  return { plan, forge, retry };
}

/** The model's text for the commits and target of `plan`, asked for by itself. */
function useDrafting(
  featureId: number,
  draftKey: string,
  draft: PullRequestDraft,
  {
    plan,
    canRedraft,
    stop,
  }: { plan: PrCreationPlan | undefined; canRedraft: boolean; stop: boolean },
): Pick<PullRequestForm, "drafting" | "redraft"> {
  const subject = plan ? `${plan.head_sha} ${plan.target_branch}` : null;
  const targetBranch = plan?.target_branch;
  // Nothing left to fill once the user wrote both.
  const describable = canRedraft && (draft.title === null || draft.body === null);
  useEffect(() => {
    if (!describable || !subject || !targetBranch) return;
    void draftText(draftKey, { featureId, subject, targetBranch });
  }, [describable, draftKey, featureId, subject, targetBranch]);
  useEffect(() => {
    if (stop) stopDrafting(draftKey);
  }, [draftKey, stop]);
  const redraft = useCallback((): void => {
    if (!subject || !targetBranch) return;
    void draftText(draftKey, { featureId, subject, targetBranch, again: true });
  }, [draftKey, featureId, subject, targetBranch]);
  return { drafting: draft.drafting?.subject === subject ? draft.drafting : null, redraft };
}

export function usePullRequestForm(featureId: number, onCreated: () => void): PullRequestForm {
  const branch = useGitStatusStore(
    (state) => selectGitDisplayStatus(featureId)(state)?.current_branch ?? "",
  );
  const draftKey = pullRequestDraftKey(featureId, branch);
  const draft = usePullRequestDraftStore(selectPullRequestDraft(draftKey));
  const readings = usePullRequestReadings(featureId, branch, draft.target);
  useLayoutEffect(() => {
    forgetCreated(draftKey);
    return () => {
      forgetCreated(draftKey);
      dismissPullRequestError(draftKey);
    };
  }, [draftKey]);
  const { retry } = readings;
  const plan = readings.plan.data;
  const forge = readings.forge.data;
  const planPending = readings.plan.isPlaceholderData;
  const block = blockOf(plan, forge);
  // The forge may have answered about the branch that was checked out before.
  const found = forge?.existing_pr?.source_branch === branch ? forge.existing_pr : null;
  const existing = draft.created ?? found;

  const canRedraft =
    plan !== undefined &&
    !planPending &&
    existing === null &&
    (block === null || block === "not-pushed");
  const { drafting, redraft } = useDrafting(featureId, draftKey, draft, {
    plan,
    canRedraft,
    stop: existing !== null,
  });
  const drafted = drafting?.text;
  const title = draft.title ?? drafted?.title ?? plan?.suggested_title ?? "";
  // The editor's own line ends, or it would report a text nobody typed.
  const body = (draft.body ?? drafted?.body ?? plan?.suggested_body ?? "").replace(/\r\n?/g, "\n");

  const canSubmit =
    plan !== undefined &&
    !planPending &&
    !existing &&
    block === null &&
    !draft.submitting &&
    title.trim() !== "";
  const submit = useSubmit({ draftKey, onCreated, retry });
  const send = useCallback((): void => {
    if (!canSubmit || !plan) return;
    void submit({
      feature_id: featureId,
      head_branch: plan.head_branch,
      head_sha: plan.head_sha,
      target_branch: plan.target_branch,
      title,
      body,
      draft: draft.draft,
    });
  }, [body, canSubmit, draft.draft, featureId, plan, submit, title]);

  return useMemo(
    () => ({
      draftKey,
      draft,
      drafting,
      canRedraft,
      title,
      body,
      plan,
      planError: readings.plan.error,
      planPending,
      forge,
      existing,
      forgeError: readings.forge.error,
      block,
      canSubmit,
      submit: send,
      redraft,
      retry,
    }),
    [
      block,
      body,
      canRedraft,
      canSubmit,
      draft,
      draftKey,
      drafting,
      existing,
      forge,
      plan,
      planPending,
      readings.forge.error,
      readings.plan.error,
      redraft,
      retry,
      send,
      title,
    ],
  );
}

type CreateRequest = Parameters<typeof createPullRequest>[1];

function useSubmit({
  draftKey,
  onCreated,
  retry,
}: {
  draftKey: string;
  onCreated: () => void;
  retry: () => void;
}): (request: CreateRequest) => Promise<void> {
  // The request outlives the dialog: closed meanwhile, the outcome is a toast
  // that names the conversation, and a failure keeps the text for next time.
  const openRef = useRef(true);
  useEffect(() => {
    openRef.current = true;
    return () => {
      openRef.current = false;
    };
  }, []);
  return useCallback(
    async (request: CreateRequest): Promise<void> => {
      const response = await createPullRequest(draftKey, request);
      const open = openRef.current;
      if (response) {
        announceCreated(response, open ? undefined : request.feature_id);
        if (open) onCreated();
        // In the same update as the closing, so the form never shows without
        // its text. A form opened again meanwhile shows the pull request.
        settleCreated(draftKey, response.pr);
        return;
      }
      const { error } = selectPullRequestDraft(draftKey)(usePullRequestDraftStore.getState());
      if (!error) return;
      // The branch may have moved, or the pull request may exist by now.
      if (open) retry();
      else
        toast.error(
          translateUi(
            "workspace.git.createPullRequest.failedInBackground",
            "The pull request was not created",
          ),
          { description: scopedToastDescription({ featureId: request.feature_id }, error) },
        );
    },
    [draftKey, onCreated, retry],
  );
}

function announceCreated(
  { pr, already_existed, draft_ignored }: PrCreateResponse,
  scopeFeatureId: number | undefined,
): void {
  const label = already_existed ? proposalExistsLabel : proposalCreatedLabel;
  const detail = draft_ignored
    ? translateUi(
        "workspace.git.createPullRequest.draftIgnored",
        "The host opened it ready for review: it does not accept drafts here.",
      )
    : undefined;
  const show = already_existed || draft_ignored ? toast.warning : toast.success;
  show(label(pr.pr_label, pr.number, translateUi), {
    description:
      scopeFeatureId === undefined
        ? detail
        : scopedToastDescription({ featureId: scopeFeatureId }, detail),
    action: {
      label: translateUi("workspace.git.createPullRequest.view", "View"),
      onClick: () => void openPullRequestExternally(pr),
    },
  });
}
