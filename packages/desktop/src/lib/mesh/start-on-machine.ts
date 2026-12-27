import { isAxiosError } from "axios";
import type {
  CloneError,
  CloneJob,
  CreateFeatureRequest,
  LaunchBranch,
  LaunchOrigin,
  PortableProjectSettings,
  Project,
} from "@/api/generated";
import { apiErrorCode } from "@/lib/api-errors";
import {
  CLONE_POLL_MS,
  cloneErrorFromResponse,
  genericCloneError,
  isCloneJobGone,
  lostJobText,
  startFailureText,
  type CloneFailureText,
} from "@/lib/project-clone";
import type { FirstPromptBranchSetup } from "@/lib/ws-envelope";
import { firstPromptBranchSetupFor, type ResolvedWorktreeChoice } from "@/lib/worktree-mode";
import { translateUi } from "@/lib/i18n/ui";
import {
  checkoutMachineBranch,
  findMachineProjectByOrigin,
  getMachineCloneJob,
  getMachineFeature,
  startMachineClone,
} from "./machine-api";
import type { MachineClient } from "./machine-client";
import { launchBranchFor, placementRefusalText } from "./launch-branch";
import { createUnderLaunchKey, discardLaunch, LaunchOutcomeUnknownError } from "./remote-create";

/** The longest wait between two polls while the clone's machine does not answer. */
const LOST_POLL_MAX_MS = 5_000;

/** Where a start on another machine is, for the composer to show. */
export type StartPhase =
  | { kind: "finding" }
  | { kind: "exporting" }
  /** `trackingLost`: the last poll failed; the clone goes on over there. */
  | { kind: "cloning"; job: CloneJob; trackingLost: boolean }
  | { kind: "creating" }
  | { kind: "opening" };

/**
 * Why a start failed, as a clone error card shows it: a typed clone error,
 * or any other failure as a generic one with a summary (`text`).
 */
export class StartOnMachineError extends Error {
  constructor(
    readonly error: CloneError,
    readonly text?: CloneFailureText,
  ) {
    super(text?.title ?? error.message);
    this.name = "StartOnMachineError";
  }
}

/** The composer's branch/worktree choice, as the other machine's API takes it. */
export interface RemoteLaunchSetup {
  /** Saved with the conversation: `skip` works in the project folder, `reuse` on an existing branch's worktree. */
  worktreeMode: "skip" | "reuse" | null;
  reuseBranch: string | null;
  /** "On branch" with another branch than the current one: checked out there first. */
  checkout: string | null;
  /** What the first prompt provisions (new worktree, new branch, reused worktree). */
  branchSetup: FirstPromptBranchSetup | undefined;
  /** The same, checked there before the conversation exists (`placementRefusalText`). */
  launchBranch: LaunchBranch;
}

/** The same choices the composer offers locally (`useAgentSendHandler`), for another machine. */
export function remoteLaunchSetup(choice: ResolvedWorktreeChoice): RemoteLaunchSetup {
  const branchSetup = firstPromptBranchSetupFor(choice);
  const launchBranch = launchBranchFor(choice);
  switch (choice.backendMode) {
    case "skip":
      return {
        worktreeMode: "skip",
        reuseBranch: null,
        checkout: choice.checkout,
        branchSetup,
        launchBranch,
      };
    case "reuse":
      // Saved with the conversation there, as `saveWorktreeChoice` does here.
      return {
        worktreeMode: "reuse",
        reuseBranch: choice.reuseBranch,
        checkout: null,
        branchSetup,
        launchBranch,
      };
    case "project_branch":
    case "new":
      return { worktreeMode: null, reuseBranch: null, checkout: null, branchSetup, launchBranch };
  }
}

export interface StartOnMachineRequest {
  /** The project on the machine that has it (this one, or the one serving the page). */
  project: Pick<Project, "id">;
  setup: RemoteLaunchSetup;
  /** The launch's identity there (`launch-keys`): a repeat never makes a second conversation. */
  launchKey: string;
}

export interface StartOnMachineDeps {
  client: MachineClient;
  /** This project's settings, from the machine that has it. */
  exportSettings: (projectId: number, signal: AbortSignal) => Promise<PortableProjectSettings>;
  /** This project's origin as its folder has it now: the project list caches it. */
  readOrigin: (projectId: number, signal: AbortSignal) => Promise<LaunchOrigin>;
  wait: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface StartedConversation {
  featureId: number;
  uuid: string;
  projectId: number;
  /** The project's folder there: the session's working directory. */
  projectPath: string;
}

/**
 * Start a conversation on another machine, talking to it directly with this
 * device's token: find the project there by its origin, clone it with this
 * project's settings when it is missing, then create the conversation with
 * the composer's branch/worktree choice. The first prompt is sent by the
 * conversation view once it opens (`pending-first-prompt`).
 */
export async function startOnMachine(
  request: StartOnMachineRequest,
  deps: StartOnMachineDeps,
  report: (phase: StartPhase) => void,
  signal: AbortSignal,
): Promise<StartedConversation> {
  report({ kind: "finding" });
  const origin = await step(() => deps.readOrigin(request.project.id, signal));
  const { origin_identity: identity, origin_url: remoteUrl } = origin;
  if (!identity || !remoteUrl) throw noOriginError();
  let project = await step(() => findMachineProjectByOrigin(deps.client, identity, signal));
  if (!project) {
    report({ kind: "exporting" });
    const settings = await step(() => deps.exportSettings(request.project.id, signal));
    project = await cloneOnMachine(remoteUrl, settings, deps, report, signal);
  }
  report({ kind: "creating" });
  const { id: projectId, path: projectPath } = project;
  const featureId = await step(() => createConversation(deps.client, projectId, request, signal));
  try {
    return await step(async () => {
      if (request.setup.checkout !== null) {
        const body = {
          project_id: projectId,
          feature_id: featureId,
          branch: request.setup.checkout,
          // Never over work in progress there: refused instead (`checkoutRefusal`).
          refuse_work_in_progress: true,
        };
        await checkoutMachineBranch(deps.client, body, signal).catch((error: unknown) => {
          throw checkoutRefusal(error) ?? error;
        });
      }
      const feature = await getMachineFeature(deps.client, featureId, signal);
      return { featureId, uuid: feature.uuid, projectId, projectPath };
    });
  } catch (error) {
    // Cancelled or failed half-way: the conversation goes, unless another client started it.
    await discardLaunch(deps.client, request.launchKey);
    throw error;
  }
}

async function createConversation(
  client: MachineClient,
  projectId: number,
  { setup, launchKey }: StartOnMachineRequest,
  signal: AbortSignal,
): Promise<number> {
  const body: CreateFeatureRequest = {
    project_id: projectId,
    type: "ws-session",
    worktree_mode: setup.worktreeMode,
    reuse_branch: setup.reuseBranch,
    launch_branch: setup.launchBranch,
  };
  return createUnderLaunchKey(client, body, { launchKey, signal }).catch((error: unknown) => {
    throw placementRefusal(error) ?? error;
  });
}

/**
 * The machine refused what the first prompt would make there, before
 * creating anything (`placementRefusalText`): the start's error, typed.
 */
function placementRefusal(error: unknown): StartOnMachineError | null {
  const text = placementRefusalText(apiErrorCode(error));
  return text === null ? null : new StartOnMachineError(genericCloneError(error), text);
}

/**
 * Clone there, polling the job until it ends; a typed error stays typed.
 * Polls back off while the machine does not answer, and only a change is reported.
 */
async function cloneOnMachine(
  remoteUrl: string,
  settings: PortableProjectSettings,
  deps: StartOnMachineDeps,
  report: (phase: StartPhase) => void,
  signal: AbortSignal,
): Promise<Project> {
  let job: CloneJob;
  try {
    job = await startMachineClone(deps.client, { remote_url: remoteUrl, settings }, signal);
  } catch (error) {
    throw cloneStartError(error);
  }
  let trackingLost = false;
  let delay = CLONE_POLL_MS;
  let reported = "";
  while (job.status === "running") {
    const shown = JSON.stringify([job.progress, trackingLost]);
    if (shown !== reported) report({ kind: "cloning", job, trackingLost });
    reported = shown;
    await deps.wait(delay, signal);
    try {
      job = await getMachineCloneJob(deps.client, job.job_id, signal);
      trackingLost = false;
      delay = CLONE_POLL_MS;
    } catch (error) {
      if (signal.aborted) throw error;
      // The service restarted: jobs live in memory, this one is gone.
      if (isCloneJobGone(error))
        throw new StartOnMachineError(genericCloneError(null), lostJobText());
      trackingLost = true;
      delay = Math.min(delay * 2, LOST_POLL_MAX_MS);
    }
  }
  if (job.status === "succeeded" && job.project) return job.project;
  throw new StartOnMachineError(job.error ?? genericCloneError(null));
}

function cloneStartError(error: unknown): StartOnMachineError {
  const typed = cloneErrorFromResponse(error);
  if (typed) return new StartOnMachineError(typed);
  return new StartOnMachineError(genericCloneError(error), startFailureText());
}

/** Any other failed request of the start, as a generic card. */
async function step<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof StartOnMachineError || isAbort(error)) throw error;
    if (error instanceof LaunchOutcomeUnknownError) throw outcomeUnknownError(error);
    throw requestFailedError(error);
  }
}

/** The machine may have created the conversation: sending again reuses it if it did. */
function outcomeUnknownError(error: LaunchOutcomeUnknownError): StartOnMachineError {
  return new StartOnMachineError(genericCloneError(error.cause), {
    title: error.message,
    hint: translateUi(
      "mesh.start.hint.outcomeUnknown",
      "Send again once the machine answers: the conversation it may have made is reused, not made twice.",
    ),
  });
}

/**
 * The other machine refused to switch its project folder ("On branch") over
 * work in progress there: what to tell the user, by the refusal's code; null
 * for any other code.
 */
export function checkoutRefusalTitle(code: string | null | undefined): string | null {
  switch (code) {
    case "CHECKOUT_UNCOMMITTED_CHANGES":
      return translateUi(
        "mesh.start.error.uncommittedChanges",
        "The project's folder on that machine has uncommitted changes",
      );
    case "CHECKOUT_AGENT_WORKING":
      return translateUi(
        "mesh.start.error.agentWorking",
        "An agent is working in the project's folder on that machine",
      );
    case "GIT_LOCAL_CHANGES_CONFLICT":
      return translateUi(
        "mesh.start.error.localFilesBlockCheckout",
        "Files in the project's folder on that machine block switching it to that branch",
      );
    case "CHECKOUT_BRANCH_SWITCHED":
      return translateUi(
        "mesh.start.error.branchSwitched",
        "The project's folder on that machine switched to another branch before the first prompt",
      );
    default:
      return null;
  }
}

function checkoutRefusalHint(code: string | null | undefined): string {
  switch (code) {
    case "CHECKOUT_UNCOMMITTED_CHANGES":
      return translateUi(
        "mesh.start.hint.uncommittedChanges",
        "Nothing was switched there. Commit or stash them on that machine, or start in a new worktree.",
      );
    case "GIT_LOCAL_CHANGES_CONFLICT":
      return translateUi(
        "mesh.start.hint.localFilesBlockCheckout",
        "Nothing was switched there. Move those files away on that machine (the details name them), or start in a new worktree.",
      );
    case "CHECKOUT_BRANCH_SWITCHED":
      return translateUi(
        "mesh.start.hint.branchSwitched",
        "The first prompt was not sent. Switch the folder back on that machine, or start in a new worktree.",
      );
    default:
      return translateUi(
        "mesh.start.hint.agentWorking",
        "Nothing was switched there. Wait until it is done, or start in a new worktree.",
      );
  }
}

/** A checkout refusal (`checkoutRefusalTitle`) as the start's error, with its hint. */
function checkoutRefusal(error: unknown): StartOnMachineError | null {
  const code = apiErrorCode(error);
  const title = checkoutRefusalTitle(code);
  if (title === null) return null;
  return new StartOnMachineError(genericCloneError(error), {
    title,
    hint: checkoutRefusalHint(code),
  });
}

/** A failed request of the start (or a step around it), with its details kept. */
export function requestFailedError(error: unknown): StartOnMachineError {
  return new StartOnMachineError(genericCloneError(error), {
    title: translateUi(
      "mesh.start.error.requestFailed",
      "The conversation could not start on this machine",
    ),
    hint: translateUi(
      "mesh.start.hint.requestFailed",
      "Check that the machine is online, then retry. The details say what went wrong.",
    ),
  });
}

function noOriginError(): StartOnMachineError {
  const message = translateUi(
    "mesh.start.noOrigin",
    "This project has no git remote, so another machine cannot get it.",
  );
  return new StartOnMachineError(genericCloneError(new Error(message)), {
    title: message,
    hint: "",
  });
}

export function isAbort(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (isAxiosError(error) && error.code === "ERR_CANCELED")
  );
}

/** A wait that ends early when the start is cancelled. */
export function abortableWait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
