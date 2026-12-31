import Axios, {
  type AxiosError,
  type AxiosRequestConfig,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from "axios";
import type { RuntimeConfig } from "@/lib/desktop-bridge-types";
import type { ConnectionReason } from "@/lib/connection-reason";
import { requiresSingleWorkspaceSettingRead } from "@/lib/json-setting";
import { desktopBridge } from "@/lib/desktop-bridge";
import { developmentApiBaseUrl } from "./runtime-origin";
import { clearDeviceToken, isBrowserRemote, readDeviceToken } from "@/lib/remote/device-token";
import {
  agentExtensionOperationTimeout,
  archiveOperationTimeout,
  autoNameOperationTimeout,
  draftAttachmentOperationTimeout,
  isNoTimeoutPath,
  managedProviderOperationTimeout,
  meshOperationTimeout,
  neovimOperationTimeout,
  projectUpdateOperationTimeout,
  publicationOperationTimeout,
  pullRequestOperationTimeout,
  worktreeRemovalOperationTimeout,
} from "./operation-timeouts";
import {
  executeStableReadRequest,
  STRICT_MODE_ABORT_GRACE_MS,
  STRICT_MODE_STABLE_RESULT_TTL_MS,
  strictModeStableReadRequestKey,
} from "./stable-read-requests";
import { trackInFlightApiRequest } from "./in-flight";
export { managedProviderOperationTimeout, publicationOperationTimeout } from "./operation-timeouts";
export {
  __resetStableReadRequestsForTests,
  strictModeStableReadRequestKey,
} from "./stable-read-requests";

let runtimeConfig: RuntimeConfig | null = null;
let runtimeConfigPromise: Promise<RuntimeConfig> | null = null;

function envFallback(): RuntimeConfig {
  return { baseUrl: developmentApiBaseUrl() };
}

async function loadRuntimeConfig(): Promise<RuntimeConfig> {
  // Remote browser: the SPA is served over HTTPS by the same Rust listener it
  // talks to, so the API is same-origin and the credential is the paired
  // device token. Must NOT fall through to `envFallback()` below — that points
  // at the local dev port (`127.0.0.1:5005`), which a remote device can't reach
  // and which would leak the wrong base URL into every request.
  if (isBrowserRemote()) {
    return { baseUrl: location.origin };
  }

  const fallback = envFallback();
  try {
    const result = await desktopBridge.runtimeConfig();
    if (result && typeof result.baseUrl === "string") {
      return { baseUrl: result.baseUrl, preferredLanguages: result.preferredLanguages };
    }
  } catch (err) {
    console.warn("[runtime-config] desktop runtime config unavailable:", err);
  }
  return fallback;
}

/** Call once at boot before mounting so sync accessors see a populated cache. */
export async function preloadRuntimeConfig(): Promise<RuntimeConfig> {
  if (runtimeConfig) return runtimeConfig;
  if (!runtimeConfigPromise) {
    runtimeConfigPromise = loadRuntimeConfig().then((cfg) => {
      runtimeConfig = cfg;
      return cfg;
    });
  }
  return runtimeConfigPromise;
}

export function getRuntimeConfigSync(): RuntimeConfig {
  return runtimeConfig ?? envFallback();
}

export function resolveApiBaseUrlSync(): string {
  return getRuntimeConfigSync().baseUrl;
}

export function getAuthTokenSync(): string | null {
  // In a remote browser the device token can change mid-session — revoked on
  // the host (→ 401 → cleared) or re-paired — so read it live instead of the
  // value frozen into the runtime config at boot. Desktop launch credentials
  // are supplied by the main process and are never readable here.
  if (isBrowserRemote()) return readDeviceToken();
  return null;
}

/** Reset cached runtime config. Tests only. */
export function __resetRuntimeConfigForTests(): void {
  runtimeConfig = null;
  runtimeConfigPromise = null;
}

const axiosInstance = Axios.create({ timeout: 30000 });
const AUTH_HEADER = "X-Cadencr-Token";

/** Run an Axios request while keeping the global in-flight counter balanced even on non-Axios throws. */
async function sendAxios<T>(config: AxiosRequestConfig): Promise<AxiosResponse<T>> {
  const finish = trackInFlightApiRequest();
  try {
    return await axiosInstance<T>(config);
  } finally {
    finish();
  }
}

// `main.tsx` awaits preload before mounting, so sync accessors are always
// populated by the time a request fires.
axiosInstance.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  if (!config.baseURL) {
    config.baseURL = resolveApiBaseUrlSync();
  }
  const token = getAuthTokenSync();
  if (token) {
    config.headers.set(AUTH_HEADER, token);
  }
  return config;
});

// In a remote browser, a 401 means the paired device token is no longer valid
// (revoked on the host, or expired). Drop it so we stop presenting a dead
// credential — the user can re-pair with a fresh code. Only the token the
// request carried is dropped: a request sent before pairing (without a token,
// or with a revoked one) that fails after it must not erase the token pairing
// just saved, or the page reloads onto the pairing screen again. Harmless on
// loopback, where the launch token never 401s mid-session.
axiosInstance.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    if (error.response?.status === 401 && isBrowserRemote()) {
      const sent = error.config?.headers?.get(AUTH_HEADER);
      if (typeof sent === "string" && sent === readDeviceToken()) clearDeviceToken();
    }
    await decodeBlobErrorBody(error);
    return Promise.reject(error);
  },
);

/**
 * A `responseType: "blob"` request receives its `{error, code}` body as a Blob
 * too. Decode it, so `apiErrorMessage` / `apiErrorCode` name the service's
 * reason instead of falling back to axios's bare status line.
 */
export async function decodeBlobErrorBody(error: AxiosError): Promise<void> {
  const response = error.response;
  if (!(response?.data instanceof Blob) || response.data.type !== "application/json") return;
  response.data = JSON.parse(await response.data.text());
}

const WORKSPACE_SETTINGS_PATH = "/api/workspace/settings";
const WORKSPACE_SETTINGS_SINGLE_PREFIX = `${WORKSPACE_SETTINGS_PATH}/`;
const WORKSPACE_SETTINGS_BULK_RESULT_TTL_MS = 500;
let workspaceSettingsBulkRequest: Promise<unknown> | null = null;
let workspaceSettingsBulkResult: { expiresAt: number; value: unknown } | null = null;
/** Bumped around every settings write so a bulk read that raced it is never cached. */
let workspaceSettingsGeneration = 0;

function invalidateWorkspaceSettingsBulk(): void {
  workspaceSettingsGeneration += 1;
  workspaceSettingsBulkRequest = null;
  workspaceSettingsBulkResult = null;
}

interface WorkspaceSettingEntry {
  key: string;
  value: string;
}

interface WorkspaceSettingValue {
  value: string | null;
}

/** How long to wait for this request; undefined for the default, 0 for no limit. */
function operationTimeout(config: AxiosRequestConfig): number | undefined {
  if (isNoTimeoutPath(config.url)) return 0;
  return (
    publicationOperationTimeout(config) ??
    managedProviderOperationTimeout(config) ??
    neovimOperationTimeout(config) ??
    agentExtensionOperationTimeout(config) ??
    archiveOperationTimeout(config) ??
    autoNameOperationTimeout(config) ??
    pullRequestOperationTimeout(config) ??
    projectUpdateOperationTimeout(config) ??
    worktreeRemovalOperationTimeout(config) ??
    draftAttachmentOperationTimeout(config) ??
    meshOperationTimeout(config)
  );
}

export async function customInstance<T>(config: AxiosRequestConfig): Promise<T> {
  const timeout = operationTimeout(config);
  const finalConfig = timeout === undefined ? config : { ...config, timeout };
  // A write makes the short-lived bulk snapshot stale: the refetch it triggers
  // must reach the server, not replay the values from before the write. A bulk
  // read sent before the write lands is dropped too, on both sides of it.
  if (isWorkspaceSettingsWrite(finalConfig)) {
    invalidateWorkspaceSettingsBulk();
    try {
      return (await sendAxios<T>(finalConfig)).data;
    } finally {
      invalidateWorkspaceSettingsBulk();
    }
  }
  const workspaceSettingKey = workspaceSingleSettingKey(finalConfig);
  // Keys requiring strict single-key semantics bypass the bulk snapshot.
  if (workspaceSettingKey && !requiresSingleWorkspaceSettingRead(workspaceSettingKey)) {
    const cachedSetting = await workspaceSettingFromBulkRequest(workspaceSettingKey);
    if (cachedSetting !== undefined) return cachedSetting as T;
  }
  if (isWorkspaceSettingsBulkGet(finalConfig)) {
    return (await fetchWorkspaceSettingsBulk(finalConfig)) as T;
  }
  const dedupeKey = strictModeStableReadRequestKey(finalConfig);
  if (dedupeKey) {
    const isDev = Boolean(import.meta.env.DEV);
    return executeStableReadRequest<T>(
      dedupeKey,
      finalConfig,
      (requestConfig) => sendAxios<T>(requestConfig).then((response) => response.data),
      {
        graceMs: isDev ? STRICT_MODE_ABORT_GRACE_MS : 0,
        resultTtlMs: isDev ? STRICT_MODE_STABLE_RESULT_TTL_MS : 0,
      },
    );
  }
  const response = await sendAxios<T>(finalConfig);
  return response.data;
}

/**
 * A plain GET through the authenticated client that resolves the whole
 * response, for byte routes whose headers describe the body. None of
 * `customInstance`'s caching or dedupe applies to these.
 */
export function customInstanceResponse<T>(config: AxiosRequestConfig): Promise<AxiosResponse<T>> {
  return sendAxios<T>({ ...config, method: "GET" });
}

function isWorkspaceSettingsWrite(config: Pick<AxiosRequestConfig, "method" | "url">): boolean {
  const method = config.method?.toUpperCase() ?? "GET";
  return method !== "GET" && config.url?.startsWith(WORKSPACE_SETTINGS_PATH) === true;
}

function isWorkspaceSettingsBulkGet(config: Pick<AxiosRequestConfig, "method" | "url">): boolean {
  const method = config.method?.toUpperCase() ?? "GET";
  return method === "GET" && config.url === WORKSPACE_SETTINGS_PATH;
}

/** Extract the decoded setting key from `/api/workspace/settings/<key>`, or null for any other URL. */
export function parseWorkspaceSingleSettingUrl(url: string): string | null {
  if (!url.startsWith(WORKSPACE_SETTINGS_SINGLE_PREFIX)) return null;
  const key = url.slice(WORKSPACE_SETTINGS_SINGLE_PREFIX.length);
  return key.length > 0 && !key.includes("/") ? decodeURIComponent(key) : null;
}

function workspaceSingleSettingKey(
  config: Pick<AxiosRequestConfig, "method" | "url">,
): string | null {
  const method = config.method?.toUpperCase() ?? "GET";
  if (method !== "GET" || typeof config.url !== "string") return null;
  return parseWorkspaceSingleSettingUrl(config.url);
}

async function workspaceSettingFromBulkRequest(
  key: string,
): Promise<WorkspaceSettingValue | undefined> {
  const cached = workspaceSettingsBulkResult;
  if (cached && cached.expiresAt > Date.now()) return workspaceSettingFromBulk(cached.value, key);
  if (!workspaceSettingsBulkRequest) return undefined;
  return workspaceSettingFromBulk(await workspaceSettingsBulkRequest, key);
}

async function fetchWorkspaceSettingsBulk(config: AxiosRequestConfig): Promise<unknown> {
  if (workspaceSettingsBulkRequest) return workspaceSettingsBulkRequest;
  const generation = workspaceSettingsGeneration;
  const request = sendAxios<unknown>(config).then((response) => response.data);
  workspaceSettingsBulkRequest = request;
  try {
    const result = await request;
    if (generation === workspaceSettingsGeneration) {
      workspaceSettingsBulkResult = {
        expiresAt: Date.now() + WORKSPACE_SETTINGS_BULK_RESULT_TTL_MS,
        value: result,
      };
    }
    return result;
  } finally {
    if (workspaceSettingsBulkRequest === request) workspaceSettingsBulkRequest = null;
  }
}

export function workspaceSettingFromBulk(
  settings: unknown,
  key: string,
): WorkspaceSettingValue | undefined {
  if (!isWorkspaceSettingEntryArray(settings)) return undefined;
  const entry = settings.find((item) => item.key === key);
  return { value: entry?.value ?? null };
}

function isWorkspaceSettingEntryArray(value: unknown): value is WorkspaceSettingEntry[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        "key" in item &&
        "value" in item &&
        typeof item.key === "string" &&
        typeof item.value === "string",
    )
  );
}

/**
 * Lightweight backend liveness probe. Used by the connection-status store
 * (periodic poll) and the connection watchdog (post-wake / post-online check).
 *
 * Resolves with `{ ok: true }` on a 2xx, `{ ok: false, reason }` otherwise.
 * Never throws — callers always receive a verdict so the status state machine
 * can stay in a known shape (no orphaned promises after a wake/sleep).
 *
 * The 5 s timeout is shorter than the default 30 s on purpose: a hung backend
 * should flip the indicator within a few seconds, not half a minute.
 */
export async function pingHealth(): Promise<
  { ok: true } | { ok: false; reason: ConnectionReason; retryAfterMs?: number }
> {
  try {
    await axiosInstance.get("/api/health", { timeout: 5000 });
    return { ok: true };
  } catch (err) {
    const axiosErr = err as AxiosError;
    if (axiosErr.code === "ECONNABORTED") {
      return { ok: false, reason: { kind: "backendTimedOut" } };
    }
    if (axiosErr.code === "ERR_NETWORK") {
      return { ok: false, reason: { kind: "backendUnreachable" } };
    }
    if (axiosErr.response) {
      // A 429 means the per-IP rate limit tripped (remote access). Surface the
      // Retry-After so reconnect logic can back off instead of hammering it.
      const { status, statusText, headers } = axiosErr.response;
      if (status === 429) {
        return {
          ok: false,
          reason: { kind: "backendRateLimited" },
          retryAfterMs: parseRetryAfterMs(headers),
        };
      }
      return {
        ok: false,
        reason: { kind: "httpError", status, statusText },
      };
    }
    return { ok: false, reason: axiosErr.message ?? { kind: "backendUnreachable" } };
  }
}

/** Parse a `Retry-After` (seconds) header into millis; defaults to one window. */
function parseRetryAfterMs(headers: AxiosResponse["headers"]): number {
  const secs = Number(headers["retry-after"]);
  if (Number.isFinite(secs) && secs > 0) return Math.min(secs * 1000, 120_000);
  return 60_000;
}

export type ErrorType<T> = AxiosError<T>;
