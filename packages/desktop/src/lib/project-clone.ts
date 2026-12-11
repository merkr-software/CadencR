import { isAxiosError } from "axios";
import { z } from "zod";
import {
  CloneErrorCode,
  CloneErrorDetail,
  CloneStage,
  type CloneError,
  type CloneProgress,
} from "@/api/generated";
import { apiErrorMessage } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";

const cloneErrorSchema = z.object({
  code: z.enum(CloneErrorCode),
  detail: z.enum(CloneErrorDetail).nullish(),
  message: z.string(),
  hint: z.string(),
  raw_output: z.string(),
  git_command: z.string(),
});

const cloneErrorBody = z.object({ details: cloneErrorSchema });

/** The typed clone error a failed `POST /api/projects/clone` carries, if any. */
export function cloneErrorFromResponse(error: unknown): CloneError | null {
  if (!isAxiosError(error)) return null;
  const parsed = cloneErrorBody.safeParse(error.response?.data);
  return parsed.success ? parsed.data.details : null;
}

/** Any other request failure, as a clone error card can show it. */
export function genericCloneError(error: unknown): CloneError {
  const message = apiErrorMessage(error, translateUi("common.unknownError", "Unknown error"));
  return {
    code: CloneErrorCode.unknown,
    detail: null,
    message,
    hint: "",
    raw_output: "",
    git_command: "",
  };
}

/** The service no longer knows the job: it restarted, and jobs live in memory. */
export function isCloneJobGone(error: unknown): boolean {
  return isAxiosError(error) && error.response?.status === 404;
}

/** The card shown when the job polled is gone. */
export function lostCloneError(): CloneError {
  return {
    code: CloneErrorCode.unknown,
    detail: null,
    message: translateUi(
      "project.clone.error.jobLost",
      "Cadencr lost track of this clone, probably because its service restarted. Start it again.",
    ),
    hint: "",
    raw_output: "",
    git_command: "",
  };
}

/** The cause in plain words, translated by code and detail. */
export function cloneErrorTitle(error: CloneError): string {
  switch (error.code) {
    case "git_missing":
      return translateUi("project.clone.error.gitMissing", "Git is not installed on this machine");
    case "auth_failed":
      return error.detail === "ssh_host_key"
        ? translateUi(
            "project.clone.error.sshHostKey",
            "This machine does not trust the host's SSH key yet",
          )
        : translateUi(
            "project.clone.error.authFailed",
            "The host refused this machine's credentials",
          );
    case "host_unreachable":
      return error.detail === "dns"
        ? translateUi("project.clone.error.dns", "The host name could not be found")
        : error.detail === "timeout"
          ? translateUi("project.clone.error.timeout", "The connection to the host timed out")
          : translateUi("project.clone.error.unreachable", "The host could not be reached");
    case "repository_not_found_or_no_access":
      return translateUi(
        "project.clone.error.notFound",
        "The repository does not exist, or this machine has no access to it",
      );
    case "destination_conflict":
      return translateUi(
        "project.clone.error.destinationConflict",
        "The clone folder already holds something else",
      );
    case "disk_full":
      return translateUi("project.clone.error.diskFull", "This machine ran out of disk space");
    case "cancelled":
      return translateUi("project.clone.error.cancelled", "The clone was cancelled");
    case "unknown":
      return error.message;
  }
}

/** What to do about it, translated; the service's English hint otherwise. */
export function cloneErrorHint(error: CloneError, host: string): string {
  switch (error.detail) {
    case "ssh_key":
      return translateUi(
        "project.clone.hint.sshKey",
        "Load your key into the SSH agent (ssh-add) or add this machine's public key to your account on the host, then retry. You can also use the HTTPS URL.",
      );
    case "ssh_host_key":
      return translateUi(
        "project.clone.hint.sshHostKey",
        "Run `ssh -T git@{{host}}` once in a terminal on this machine, check the fingerprint and accept it, then retry.",
        { host },
      );
    case "https_credentials":
      return translateUi(
        "project.clone.hint.httpsCredentials",
        "Set up a Git credential helper (or sign in with your forge's CLI, such as gh auth login) or use a personal access token, then retry. You can also use the SSH URL.",
      );
    case "dns":
      return translateUi(
        "project.clone.hint.dns",
        "Check the URL for typos, and this machine's network, DNS or VPN.",
      );
    case "timeout":
    case "network":
      return translateUi(
        "project.clone.hint.network",
        "Check this machine's network, VPN, proxy or firewall, then retry.",
      );
    case "other_repository":
    case "not_empty":
      return translateUi(
        "project.clone.hint.destination",
        "Move or delete that folder, then retry.",
      );
    default:
      return codeHint(error);
  }
}

function codeHint(error: CloneError): string {
  switch (error.code) {
    case "git_missing":
      return translateUi(
        "project.clone.hint.gitMissing",
        "Install Git (on macOS: xcode-select --install; on Linux: your distribution's git package), then retry.",
      );
    case "repository_not_found_or_no_access":
      return translateUi(
        "project.clone.hint.notFound",
        "Check the URL. For a private repository, make sure the account Git uses on this machine has access.",
      );
    case "disk_full":
      return translateUi("project.clone.hint.diskFull", "Free some disk space, then retry.");
    case "cancelled":
      return translateUi(
        "project.clone.hint.cancelled",
        "Nothing was kept; retry whenever you want.",
      );
    default:
      return error.hint;
  }
}

/** The running stage, in words, with its percent when git gives one. */
export function cloneStageLabel(progress: CloneProgress): string {
  const label = stageLabel(progress.stage);
  return progress.percent == null ? label : `${label} · ${progress.percent}%`;
}

function stageLabel(stage: CloneStage): string {
  switch (stage) {
    case "connecting":
      return translateUi("project.clone.stage.connecting", "Connecting to the host…");
    case "preparing":
      return translateUi("project.clone.stage.preparing", "The host is preparing the repository…");
    case "receiving":
      return translateUi("project.clone.stage.receiving", "Receiving objects");
    case "resolving":
      return translateUi("project.clone.stage.resolving", "Resolving deltas");
    case "checking_out":
      return translateUi("project.clone.stage.checkingOut", "Writing files");
    case "registering":
      return translateUi("project.clone.stage.registering", "Adding the project…");
  }
}

/** Overall progress (0–100) across the stages, for one steady bar. */
export function cloneOverallPercent(progress: CloneProgress): number | null {
  const ranges: Record<CloneStage, [number, number]> = {
    connecting: [0, 0],
    preparing: [0, 5],
    receiving: [5, 80],
    resolving: [80, 92],
    checking_out: [92, 99],
    registering: [99, 100],
  };
  const [start, end] = ranges[progress.stage];
  if (progress.stage === "connecting") return null;
  const within = progress.percent ?? 0;
  return Math.round(start + ((end - start) * within) / 100);
}
