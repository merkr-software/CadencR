/**
 * What the user wrote in the pull request form, and the text drafted for it.
 *
 * Kept out of the dialog so nothing typed is lost when it closes: to push the
 * branch, on a forge error, or by a stray Escape. Renderer memory only, one
 * entry per conversation and branch.
 */
import { create } from "zustand";
import {
  draftPullRequestText,
  postPrCreate,
  type PrCreateRequest,
  type PrCreateResponse,
  type PrSummary,
  type PullRequestText,
} from "@/api/generated";
import { apiErrorCode, apiErrorMessage, isUnanswered } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";

export interface TextDrafting {
  /** The commit and target the text describes. */
  subject: string;
  status: "running" | "done" | "failed";
  /** Stays while the same subject is drafted again. */
  text: PullRequestText | null;
  error: string | null;
}

export interface PullRequestDraft {
  /** `null` until the user types: the field then shows the suggested text. */
  title: string | null;
  body: string | null;
  /** `null` for the branch's own target. */
  target: string | null;
  draft: boolean;
  drafting: TextDrafting | null;
  submitting: boolean;
  /** What the last attempt opened, for a form that is still on screen. */
  created: PrSummary | null;
  /** Why the last attempt failed, in the forge's words when it gave some. */
  error: string | null;
}

export type PullRequestFields = Pick<PullRequestDraft, "title" | "body" | "target" | "draft">;

const EMPTY_PULL_REQUEST_DRAFT: PullRequestDraft = {
  title: null,
  body: null,
  target: null,
  draft: false,
  drafting: null,
  submitting: false,
  created: null,
  error: null,
};

const MAX_DRAFTS = 50;

interface PullRequestDraftState {
  drafts: ReadonlyMap<string, PullRequestDraft>;
}

export const usePullRequestDraftStore = create<PullRequestDraftState>(() => ({
  drafts: new Map(),
}));

export function pullRequestDraftKey(featureId: number, branch: string): string {
  return `${featureId}:${branch}`;
}

export function selectPullRequestDraft(
  key: string,
): (state: PullRequestDraftState) => PullRequestDraft {
  return (state) => state.drafts.get(key) ?? EMPTY_PULL_REQUEST_DRAFT;
}

function readDraft(key: string): PullRequestDraft {
  return selectPullRequestDraft(key)(usePullRequestDraftStore.getState());
}

function patchDraft(key: string, patch: Partial<PullRequestDraft>): void {
  usePullRequestDraftStore.setState(({ drafts }) => {
    const next = new Map(drafts);
    // Re-inserted last, so the cap drops the one left alone the longest.
    next.delete(key);
    next.set(key, { ...(drafts.get(key) ?? EMPTY_PULL_REQUEST_DRAFT), ...patch });
    if (next.size > MAX_DRAFTS) next.delete(next.keys().next().value!);
    return { drafts: next };
  });
}

export function editPullRequestDraft(key: string, fields: Partial<PullRequestFields>): void {
  patchDraft(key, fields);
}

/** Forget what was typed, so both fields show the drafted text. */
export function takeDraftedText(key: string): void {
  patchDraft(key, { title: null, body: null });
}

/** An attempt's failure goes with the form that showed it; the text stays. */
export function dismissPullRequestError(key: string): void {
  if (readDraft(key).error !== null) patchDraft(key, { error: null });
}

/** One model at a time per form: its answer about a former state is of no use. */
const draftingRequests = new Map<string, AbortController>();

/** Stop the model when nobody waits for its text any more. */
export function stopDrafting(key: string): void {
  draftingRequests.get(key)?.abort();
  draftingRequests.delete(key);
  if (readDraft(key).drafting?.status === "running") patchDraft(key, { drafting: null });
}

/** The branch is proposed: what was written for it is of no use any more. */
export function settleCreated(key: string, pr: PrSummary): void {
  stopDrafting(key);
  patchDraft(key, { ...EMPTY_PULL_REQUEST_DRAFT, created: pr });
}

/** A form opens or closes: what it created is the forge's to say from now on. */
export function forgetCreated(key: string): void {
  if (readDraft(key).created === null) return;
  usePullRequestDraftStore.setState(({ drafts }) => {
    const next = new Map(drafts);
    next.delete(key);
    return { drafts: next };
  });
}

interface DraftTextRequest {
  featureId: number;
  subject: string;
  targetBranch: string;
  /** Ask again although this subject already has an answer. */
  again?: boolean;
}

/**
 * Have the title and description written. Asked once per commit and target,
 * whether it worked or not; the answer never touches what the user typed.
 */
export async function draftText(
  key: string,
  { featureId, subject, targetBranch, again = false }: DraftTextRequest,
): Promise<void> {
  const known = readDraft(key).drafting;
  const sameSubject = known?.subject === subject;
  if (sameSubject && (!again || known.status === "running")) return;
  const running: TextDrafting = {
    subject,
    status: "running",
    text: sameSubject ? known.text : null,
    error: null,
  };
  stopDrafting(key);
  const request = new AbortController();
  draftingRequests.set(key, request);
  patchDraft(key, { drafting: running });
  // Stopped, or replaced by the text of another commit or target: this answer
  // is about something else.
  const settle = (result: Partial<TextDrafting>): void => {
    if (readDraft(key).drafting === running)
      patchDraft(key, { drafting: { ...running, ...result } });
  };
  try {
    const text = await draftPullRequestText(
      featureId,
      { target_branch: targetBranch },
      request.signal,
    );
    settle({ status: "done", text });
  } catch (error) {
    settle({ status: "failed", error: draftingErrorMessage(error) });
  } finally {
    if (draftingRequests.get(key) === request) draftingRequests.delete(key);
  }
}

function draftingErrorMessage(error: unknown): string {
  const code = apiErrorCode(error);
  if (code === "PR_TEXT_TIMEOUT" || isUnanswered(error))
    return translateUi("workspace.git.createPullRequest.draftTimeout", "The model took too long.");
  if (code === "PR_TEXT_EMPTY")
    return translateUi(
      "workspace.git.createPullRequest.draftUnusable",
      "The model's answer could not be used.",
    );
  if (code === "PR_TEXT_UNAVAILABLE")
    return translateUi(
      "workspace.git.createPullRequest.draftModelSilent",
      "The model that names conversations and writes pull requests did not answer.",
    );
  return apiErrorMessage(
    error,
    translateUi("workspace.git.createPullRequest.draftUnavailable", "The model did not answer."),
  );
}

/**
 * Open the pull request; {@link settleCreated} then ends the attempt, together
 * with whatever the form does. `null` when it failed (the reason is in the
 * draft, with everything typed) or when an attempt is already running, so a
 * second press of the button asks for nothing.
 */
export async function createPullRequest(
  key: string,
  request: PrCreateRequest,
): Promise<PrCreateResponse | null> {
  if (readDraft(key).submitting) return null;
  patchDraft(key, { submitting: true, error: null });
  try {
    return await postPrCreate(request);
  } catch (error) {
    patchDraft(key, { submitting: false, error: creationErrorMessage(error) });
    return null;
  }
}

function creationErrorMessage(error: unknown): string {
  if (isUnanswered(error))
    return translateUi(
      "workspace.git.createPullRequest.unanswered",
      "No answer came back, so it may have been created all the same. Trying again looks for it first.",
    );
  return apiErrorMessage(
    error,
    translateUi("workspace.git.createPullRequest.failed", "It could not be created."),
  );
}
