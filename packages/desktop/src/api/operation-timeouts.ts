import type { AxiosRequestConfig } from "axios";

type TimeoutConfig = Pick<AxiosRequestConfig, "method" | "timeout" | "url">;

/**
 * Endpoints that drive long-running processes. The 30 s default is way too
 * tight for these:
 * - `/api/git/commit` fires pre-commit hooks (full test suite easily ≥ minutes).
 * - `/api/git/push` waits on remote network.
 * - `/api/git/update-branch` (and `/continue`, `/abort`) and `/api/git/merge`
 *   can rebase, merge, or transfer large histories across the network for well
 *   over 30 s.
 * - `/api/lsp/sessions` may trigger a 30 MB+ rust-analyzer download on the
 *   first open in a Rust workspace. The backend has its own 5-min download
 *   timeout; the renderer just needs to not give up on the POST first.
 *
 * For these calls we disable the timeout entirely.
 */
const NO_TIMEOUT_PATHS = [
  "/api/git/commit",
  "/api/git/push",
  "/api/git/update-branch",
  "/api/git/merge",
  "/api/lsp/sessions",
];

/**
 * Matches a `NO_TIMEOUT_PATHS` entry on a full path-segment boundary so
 * `/api/git/commit` does not accidentally disable timeouts on
 * `/api/git/commit-log`.
 */
export function isNoTimeoutPath(url: string | undefined): boolean {
  if (typeof url !== "string") return false;
  return NO_TIMEOUT_PATHS.some(
    (path) =>
      url.startsWith(path) &&
      (url.length === path.length || url[path.length] === "/" || url[path.length] === "?"),
  );
}

// Allow the service to return its own error after up to 120 s for provider
// preparation, 30 s for the title and 15 s for cleanup.
const AUTO_NAME_PATH = /^\/api\/features\/\d+\/auto-name(?:\?|$)/;

export function autoNameOperationTimeout(config: TimeoutConfig): number | undefined {
  if (config.timeout !== undefined) return config.timeout;
  return config.method?.toUpperCase() === "POST" &&
    typeof config.url === "string" &&
    AUTO_NAME_PATH.test(config.url)
    ? 180000
    : undefined;
}

// Drafting gets 60 s after the same provider preparation and cleanup as a title.
const PULL_REQUEST_TEXT_PATH = /^\/api\/features\/\d+\/pull-request-text(?:\?|$)/;
// Opening one asks the forge up to three times: is there one already, open it,
// and is it there after an answer that never came.
const PULL_REQUEST_CREATE_PATH = /^\/api\/git\/pr\/create(?:\?|$)/;

export function pullRequestOperationTimeout(config: TimeoutConfig): number | undefined {
  if (config.timeout !== undefined) return config.timeout;
  if (config.method?.toUpperCase() !== "POST" || typeof config.url !== "string") return undefined;
  if (PULL_REQUEST_TEXT_PATH.test(config.url)) return 210000;
  return PULL_REQUEST_CREATE_PATH.test(config.url) ? 120000 : undefined;
}

const LONG_PUBLICATION_PATH =
  /^\/api\/projects\/\d+\/(?:publication-release(?:\/preview)?|publication-contribution|publication-registry(?:\/preview)?)$/;

export function publicationOperationTimeout(config: TimeoutConfig): number | undefined {
  if (config.timeout !== undefined) return config.timeout;
  const method = config.method?.toUpperCase() ?? "GET";
  return method === "POST" &&
    typeof config.url === "string" &&
    LONG_PUBLICATION_PATH.test(config.url)
    ? 190000
    : undefined;
}

// Backend permits 60 seconds for the download and 90 seconds for the complete
// conformance probe. Allow 30 seconds for bounded extraction/activation overhead.
const LONG_MANAGED_PROVIDER_PATH =
  /^\/api\/agents\/managed-providers(?:\/[^/]+\/(?:update|rollback))?$/;

export function managedProviderOperationTimeout(config: TimeoutConfig): number | undefined {
  if (config.timeout !== undefined) return config.timeout;
  return config.method?.toUpperCase() === "POST" &&
    typeof config.url === "string" &&
    LONG_MANAGED_PROVIDER_PATH.test(config.url)
    ? 180000
    : undefined;
}

const NEOVIM_STARTUP_PATH = /^\/api\/(?:neovim\/start|features\/\d+\/neovim\/open)$/;

export function neovimOperationTimeout(config: TimeoutConfig): number | undefined {
  if (config.timeout !== undefined) return config.timeout;
  // Initialization gets 90 seconds, with 10 seconds each for connecting and
  // opening. Keep the renderer's request alive until the backend can reply.
  return config.method?.toUpperCase() === "POST" &&
    typeof config.url === "string" &&
    NEOVIM_STARTUP_PATH.test(config.url)
    ? 120000
    : undefined;
}

// Skills and MCP servers install by running the agent CLIs, which fetch from
// the network (backend budget: 180 s per command; an MCP update runs four,
// a marketplace refresh then a listing two in a row). The backend finishes a
// change even when this gives up, so a timeout only loses the confirmation.
const AGENT_EXTENSION_PATH = /^\/api\/agent-extensions\//;

export function agentExtensionOperationTimeout(config: TimeoutConfig): number | undefined {
  if (config.timeout !== undefined) return config.timeout;
  if (typeof config.url !== "string" || !AGENT_EXTENSION_PATH.test(config.url)) return undefined;
  return config.method?.toUpperCase() === "POST" ? 900000 : 600000;
}

// Archiving, and retrying its cleanup, answer once the whole cleanup has run
// (terminals, browser tabs, worktree removal, branch deletion). The worktree
// removal alone may run the project's destroy commands for up to 10 minutes.
// The cleanup goes on if the request gives up; only the confirmation is lost.
const ARCHIVE_PATH = /^\/api\/features\/\d+\/archive(?:-cleanup\/retry)?$/;

export function archiveOperationTimeout(config: TimeoutConfig): number | undefined {
  if (config.timeout !== undefined) return config.timeout;
  return config.method?.toUpperCase() === "POST" &&
    typeof config.url === "string" &&
    ARCHIVE_PATH.test(config.url)
    ? 720000
    : undefined;
}

// A file attached to a draft weighs up to 20 MB, a third more once encoded,
// and a paired phone may be on a slow link: 5 minutes is under 1 Mbit/s.
const DRAFT_ATTACHMENT_PATH = /^\/api\/features\/\d+\/draft-attachments\/[^/?]+$/;

export function draftAttachmentOperationTimeout(config: TimeoutConfig): number | undefined {
  if (config.timeout !== undefined) return config.timeout;
  return typeof config.url === "string" && DRAFT_ATTACHMENT_PATH.test(config.url)
    ? 300000
    : undefined;
}

// Removing a worktree first runs the project's destroy commands inside it,
// which the service stops after 10 minutes; leave a minute for the removal.
const WORKTREE_REMOVAL_PATH = /^\/api\/git\/worktree\/(?:safe|orphan)(?:\?|$)/;

export function worktreeRemovalOperationTimeout(config: TimeoutConfig): number | undefined {
  if (config.timeout !== undefined) return config.timeout;
  return config.method?.toUpperCase() === "DELETE" &&
    typeof config.url === "string" &&
    WORKTREE_REMOVAL_PATH.test(config.url)
    ? 660000
    : undefined;
}

// Renaming or moving a project folder answers once the folder moved, which a
// move to another volume does by copying it. The move goes on if the request
// gives up; only the confirmation is lost.
const PROJECT_UPDATE_PATH = /^\/api\/projects\/\d+$/;

export function projectUpdateOperationTimeout(config: TimeoutConfig): number | undefined {
  if (config.timeout !== undefined) return config.timeout;
  return config.method?.toUpperCase() === "PATCH" &&
    typeof config.url === "string" &&
    PROJECT_UPDATE_PATH.test(config.url)
    ? 600000
    : undefined;
}

// Pairing has one 45 s deadline end to end on the service (every address of
// the code included), and unpairing first pushes pending revocations to the
// machine for up to 30 s before it revokes it. Wait for the service's own
// answer, which says what failed, instead of the default 30 s cut.
const MESH_PAIR_PATH = /^\/api\/mesh\/pair$/;
const MESH_UNPAIR_PATH = /^\/api\/mesh\/nodes\/[^/?]+(?:\?|$)/;

export function meshOperationTimeout(config: TimeoutConfig): number | undefined {
  if (config.timeout !== undefined) return config.timeout;
  if (typeof config.url !== "string") return undefined;
  const method = config.method?.toUpperCase();
  const long =
    (method === "POST" && MESH_PAIR_PATH.test(config.url)) ||
    (method === "DELETE" && MESH_UNPAIR_PATH.test(config.url));
  return long ? 60000 : undefined;
}
