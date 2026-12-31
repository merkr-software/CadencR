import { isAxiosError } from "axios";
import { toast } from "@/lib/toast";
import type { ToastScope } from "@/lib/toast/types";
import { translateUi, type UiTranslator } from "@/lib/i18n/ui";

interface ApiErrorBody {
  error?: unknown;
  code?: unknown;
  details?: unknown;
}

/** Electron prefixes errors thrown by an `ipcMain.handle` handler; keep only the handler's message. */
const ELECTRON_IPC_PREFIX = /^Error invoking remote method '[^']+': (?:Error: )?/;
const LEADING_ERROR_PREFIX = /^Error:\s*/;

export function stripElectronIpcPrefix(message: string): string {
  return message.replace(ELECTRON_IPC_PREFIX, "").replace(LEADING_ERROR_PREFIX, "").trim();
}

export function apiErrorMessage(
  err: unknown,
  fallback: string,
  t: UiTranslator = translateUi,
): string {
  const code = apiErrorCode(err);
  if (code === WORKTREE_UNAVAILABLE) return worktreeUnavailableMessage(t);
  if (code === FILE_SEARCH_ROOT_UNREADABLE) {
    return t("search.files.rootUnreadable", "The project folder can't be read");
  }
  const backendMessage = backendErrorMessage(err);
  if (backendMessage) return backendMessage;
  if (err instanceof Error && err.message.trim().length > 0) return err.message;
  return fallback;
}

/** Surface an error to the user as a toast, using the shared message extraction. */
export function toastError(err: unknown, fallback: string, scope?: ToastScope): void {
  toast.error(apiErrorMessage(err, fallback), { scope });
}

function apiErrorBody(err: unknown): ApiErrorBody | null {
  if (!isAxiosError(err)) return null;
  const data: unknown = err.response?.data;
  return isApiErrorBody(data) ? data : null;
}

function backendErrorMessage(err: unknown): string | null {
  if (!isAxiosError(err)) return null;
  const data: unknown = err.response?.data;
  if (typeof data === "string") {
    const trimmed = data.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (!isApiErrorBody(data)) return null;
  const error = data.error;
  return typeof error === "string" && error.trim().length > 0 ? error : null;
}

/** A settings file the service could not read; the message names it and the cause. */
const SETTINGS_READ_FAILED = "SETTINGS_READ_FAILED";
export const WORKTREE_UNAVAILABLE = "WORKTREE_UNAVAILABLE";
export const EDITOR_PATH_IS_DIRECTORY = "EDITOR_PATH_IS_DIRECTORY";
export const EDITOR_BINARY_FILE = "EDITOR_BINARY_FILE";
export const EDITOR_NON_UTF8_FILE = "EDITOR_NON_UTF8_FILE";
/** The file search's root folder is gone, not a folder, or not readable. */
const FILE_SEARCH_ROOT_UNREADABLE = "FILE_SEARCH_ROOT_UNREADABLE";

export function worktreeUnavailableMessage(t: UiTranslator): string {
  return t(
    "workspace.git.status.worktreeUnavailableDetail",
    "The feature's worktree is no longer available",
  );
}

/** An invalid settings document or stored value that needs to be repaired. */
export function isSettingsRepairError(code: string | null): boolean {
  return code === SETTINGS_READ_FAILED || code === "SETTINGS_INVALID";
}

/**
 * A query `retry` predicate: the app-wide single retry (`lib/queryClient.ts`),
 * except for a refusal whose `code` is in `final`, which asking again only
 * meets again.
 */
function retryOnceUnless(
  final: ReadonlySet<string>,
): (failureCount: number, error: unknown) => boolean {
  return (failureCount, error) => {
    const code = apiErrorCode(error);
    return failureCount < 1 && (code === null || !final.has(code));
  };
}

/**
 * Retries once, except a diff or file refused for its size (`413`), which a
 * retry only recomputes (up to a 10 MiB diff or a 16 MiB file) to be refused
 * again.
 */
export const retryUnlessRefusedForSize = retryOnceUnless(
  new Set(["DIFF_TOO_LARGE", "FILE_TOO_LARGE"]),
);

/** Retries a file search once, except when its root folder can't be read. */
export const retryUnlessSearchRootUnreadable = retryOnceUnless(
  new Set([FILE_SEARCH_ROOT_UNREADABLE]),
);

/** The stable `code` of a service error body (`{error, code}`), if there is one. */
export function apiErrorCode(err: unknown): string | null {
  const body = apiErrorBody(err);
  return body && typeof body.code === "string" ? body.code : null;
}

/** A string field inside a service error's public `details` object, if present. */
export function apiErrorDetailString(err: unknown, key: string): string | null {
  const details = apiErrorBody(err)?.details;
  if (typeof details !== "object" || details === null || !(key in details)) {
    return null;
  }
  const value = Reflect.get(details, key);
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function isApiErrorBody(value: unknown): value is ApiErrorBody {
  return typeof value === "object" && value !== null;
}

/** The service could not be reached: it is down or restarting. */
export function isNetworkError(error: unknown): boolean {
  return isAxiosError(error) && error.code === "ERR_NETWORK";
}

const TIMEOUT_CODES: ReadonlySet<string> = new Set(["ECONNABORTED", "ETIMEDOUT"]);
/** What a proxy answers in the service's place when it can't reach it. */
const GATEWAY_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);

/**
 * The service never answered: it is down, hung, or the network is gone. That
 * says nothing about what was asked for, and the sidebar's footer already
 * says it once for the whole app: do not repeat it on each item.
 */
export function isUnanswered(error: unknown): boolean {
  if (!isAxiosError(error)) return false;
  if (!error.response) {
    return isNetworkError(error) || (error.code !== undefined && TIMEOUT_CODES.has(error.code));
  }
  return GATEWAY_STATUSES.has(error.response.status) && apiErrorCode(error) === null;
}

/** A request the service answered `404`: for some reads, an ordinary "none" rather than a failure. */
export function isNotFound(error: unknown): boolean {
  return isAxiosError(error) && error.response?.status === 404;
}

/** A route this client has no right to call, one another version doesn't know included. */
export function isForbidden(error: unknown): boolean {
  return isAxiosError(error) && error.response?.status === 403;
}

const MAX_RETRY_DELAY_MS = 5_000;

/**
 * Query options for what every sidebar row reads. While the service does not
 * answer, a row keeps what it last showed (or its skeleton) and asks again:
 * the footer reports the lost connection, once. Any real answer, an error
 * included, ends the wait. `always`: the service usually runs on this very
 * machine, which needs no internet connection to reach it.
 */
export const UNTIL_ANSWERED = {
  networkMode: "always",
  retry: (_failures: number, error: unknown): boolean => isUnanswered(error),
  retryDelay: (attempt: number): number => Math.min(1_000 * 2 ** attempt, MAX_RETRY_DELAY_MS),
} as const;
