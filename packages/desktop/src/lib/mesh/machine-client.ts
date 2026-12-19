import Axios, {
  AxiosHeaders,
  type AxiosError,
  type AxiosInstance,
  type InternalAxiosRequestConfig,
} from "axios";
import { decodeBlobErrorBody } from "@/api/client";
import { trackInFlightApiRequest } from "@/api/in-flight";
import type { WebSocketFactory } from "@/lib/ws-connection";
import { desktopPeerTransport, type PeerTransport } from "./peer-transport";

const AUTH_HEADER = "X-Cadencr-Token";
const REDACTED = "[redacted]";
/** A machine across the network answers slower than the local service: still bounded. */
const MACHINE_REQUEST_TIMEOUT_MS = 20_000;

export interface MachineRequest {
  params?: Record<string, unknown>;
  signal?: AbortSignal;
}

/**
 * The API of one machine of the mesh, as this client reaches it: its own base
 * URL and this device's token there. Later slices send prompts and gate
 * answers through the same client (`getMachineClient`).
 */
export interface MachineClient {
  readonly nodeId: string;
  readonly baseUrl: string;
  get<T>(url: string, request?: MachineRequest): Promise<T>;
  post<T>(url: string, body: unknown, request?: MachineRequest): Promise<T>;
  patch<T>(url: string, body: unknown, request?: MachineRequest): Promise<T>;
  put<T>(url: string, body: unknown, request?: MachineRequest): Promise<T>;
  delete<T>(url: string, request?: MachineRequest): Promise<T>;
  /**
   * The machine's WebSocket endpoint, the subprotocols that carry this
   * device's token, and the desktop shell's socket when it opens it.
   */
  socket(): { url: string; protocols: string[]; createSocket?: WebSocketFactory };
}

export interface MachineClientOptions {
  nodeId: string;
  baseUrl: string;
  /** This device's token on that machine. */
  token: string;
  /** The machine refused the token (401) or this device (403): the registry asks for a new one. */
  onAuthRejected: (error: AxiosError) => void;
  /** How TLS calls go out; defaults to the desktop shell's, none in a browser. */
  transport?: PeerTransport | null;
}

/**
 * The same request and error handling as the local client (`api/client.ts`):
 * the token header, `{error, code}` bodies decoded from blobs, the in-flight
 * counter. Only the base URL and the credential differ, and a refusal goes to
 * the registry instead of clearing the paired device token.
 */
export function createMachineClient(options: MachineClientOptions): MachineClient {
  const transport =
    options.transport === undefined ? desktopPeerTransport(options.nodeId) : options.transport;
  // The desktop window opens no TLS connection itself: its shell does, and
  // checks the certificate pinned for this machine at that exact origin
  // before the token goes out.
  const shell = transport !== null && options.baseUrl.startsWith("https:") ? transport : null;
  const instance: AxiosInstance = Axios.create({
    baseURL: options.baseUrl,
    timeout: MACHINE_REQUEST_TIMEOUT_MS,
    ...(shell ? { adapter: "fetch" as const, env: { fetch: shell.fetch } } : {}),
  });
  instance.interceptors.request.use((config: InternalAxiosRequestConfig) => {
    config.headers.set(AUTH_HEADER, options.token);
    return config;
  });
  instance.interceptors.response.use(
    (response) => response,
    async (error: AxiosError) => {
      redactCredential(error);
      const status = error.response?.status;
      if (status === 401 || status === 403) options.onAuthRejected(error);
      await decodeBlobErrorBody(error);
      return Promise.reject(error);
    },
  );
  const send = async <T>(run: () => Promise<{ data: T }>): Promise<T> => {
    const finish = trackInFlightApiRequest();
    try {
      return (await run()).data;
    } finally {
      finish();
    }
  };
  return {
    nodeId: options.nodeId,
    baseUrl: options.baseUrl,
    get: (url, request) =>
      send(() => instance.get(url, { params: request?.params, signal: request?.signal })),
    post: (url, body, request) =>
      send(() => instance.post(url, body, { params: request?.params, signal: request?.signal })),
    patch: (url, body, request) =>
      send(() => instance.patch(url, body, { params: request?.params, signal: request?.signal })),
    put: (url, body, request) =>
      send(() => instance.put(url, body, { params: request?.params, signal: request?.signal })),
    delete: (url, request) =>
      send(() => instance.delete(url, { params: request?.params, signal: request?.signal })),
    socket: () => ({
      url: `${options.baseUrl.replace(/^http/, "ws")}/ws`,
      protocols: [`cadencr-token.${options.token}`],
      createSocket: shell?.createSocket,
    }),
  };
}

/**
 * An error leaves the client without this device's token: whatever logs it,
 * reports it or keeps it (the console, a toast's cause, diagnostics) sees the
 * request it was, not the credential it carried.
 */
function redactCredential(error: AxiosError): void {
  for (const config of [error.config, error.response?.config]) {
    if (config?.headers)
      config.headers = AxiosHeaders.from(config.headers).set(AUTH_HEADER, REDACTED);
  }
}

/** A machine URL as an origin the client can call: `https://host[:port]`, nothing after it. */
export function machineBaseUrl(rawUrl: string): string | null {
  if (!URL.canParse(rawUrl)) return null;
  const url = new URL(rawUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  return url.origin;
}
