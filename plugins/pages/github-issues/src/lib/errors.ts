import { toCadencrError } from "@cadencr/tab-sdk";

export type PageErrorKind =
  /** No GitHub account in Cadencr yet. */
  | "not-connected"
  /** GitHub refused the account's credentials. */
  | "signed-out"
  | "rate-limited"
  | "not-found"
  /** The project's repository is no longer the one that was listed. */
  | "moved"
  /** The pull request has other commits than those on screen. */
  | "new-commits"
  /** GitHub understood, and said no. */
  | "refused"
  /** GitHub did not answer, or not properly. */
  | "unavailable"
  /** The user said no to what CadencR asked them. */
  | "declined"
  /** Anything else, on this computer. */
  | "failed";

export class PageError extends Error {
  readonly kind: PageErrorKind;
  /** `rate-limited`: when to ask again, in epoch milliseconds. */
  readonly retryAt: number | null;

  constructor(kind: PageErrorKind, message: string, retryAt: number | null = null) {
    super(message);
    this.name = "PageError";
    this.kind = kind;
    this.retryAt = retryAt;
  }
}

/** By the service's code, without its `ISSUES_` or `PULLS_`. */
const KINDS: Record<string, PageErrorKind> = {
  NOT_CONNECTED: "not-connected",
  AUTH_REJECTED: "signed-out",
  RATE_LIMITED: "rate-limited",
  REPOSITORY_CHANGED: "moved",
  HEAD_CHANGED: "new-commits",
  NOT_FOUND: "not-found",
  IMAGE_NOT_FOUND: "not-found",
  NO_REPOSITORY: "not-found",
  UNSUPPORTED_HOST: "not-found",
  REFUSED: "refused",
  INVALID: "refused",
  UNAVAILABLE: "unavailable",
  USER_DECLINED: "declined",
};
/** GitHub counts searches by the minute. */
const RATE_LIMIT_WAIT_MS = 60_000;

export function asPageError(error: unknown): PageError {
  if (error instanceof PageError) return error;
  const { code, message } = toCadencrError(error);
  const kind = KINDS[code.replace(/^(ISSUES|PULLS)_/, "")] ?? "failed";
  return new PageError(
    kind,
    message,
    kind === "rate-limited" ? Date.now() + RATE_LIMIT_WAIT_MS : null,
  );
}

/** What the service answers, its failures as `PageError`. */
export async function answered<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    throw asPageError(error);
  }
}
