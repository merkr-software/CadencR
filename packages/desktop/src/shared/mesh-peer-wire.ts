/**
 * The desktop shell's transport to the other machines of the mesh: the
 * renderer hands main each call to a paired machine, main opens the TLS
 * connection itself and checks the certificate pinned for that machine at that exact origin
 * (`electron/main/mesh-peer-*.ts`). These are the messages they exchange;
 * main validates what the renderer sends against them with Zod, which the
 * preload, that only forwards them, does not bundle.
 */

/** IPC channels: the pin refresh and a request (invoke), its abort (send), a socket (port). */
export const MESH_PEER_REFRESH_CHANNEL = "mesh:refresh-peer-pins";
export const MESH_PEER_FETCH_CHANNEL = "mesh:peer-fetch";
export const MESH_PEER_FETCH_ABORT_CHANNEL = "mesh:peer-fetch-abort";
export const MESH_PEER_SOCKET_CHANNEL = "mesh:peer-socket";

/** Closed on purpose. */
export const PEER_SOCKET_CLOSE_NORMAL = 1000;
/** No close frame: the transport failed, or the upgrade was refused. */
export const PEER_SOCKET_CLOSE_ABNORMAL = 1006;

export interface MeshPeerFetchRequest {
  /** The paired machine the call is for: main checks that `url` is one of its addresses. */
  nodeId: string;
  /** `https://host[:port]/…` of that machine. */
  url: string;
  method: string;
  headers: Array<[string, string]>;
  body: Uint8Array | null;
}

export interface MeshPeerFetchResponse {
  status: number;
  statusText: string;
  headers: Array<[string, string]>;
  body: Uint8Array<ArrayBuffer>;
}

export interface MeshPeerSocketRequest {
  /** The paired machine the socket is for: main checks that `url` is one of its addresses. */
  nodeId: string;
  /** `wss://host[:port]/…` of that machine. */
  url: string;
  protocols: string[];
}

/** Main to renderer, on the socket's port. */
export type MeshPeerSocketEvent =
  | { type: "open"; protocol: string }
  | { type: "message"; data: string | ArrayBuffer }
  | { type: "error"; message: string }
  | { type: "close"; code: number; reason: string; wasClean: boolean };

/** Renderer to main, on the socket's port. */
export type MeshPeerSocketCommand =
  | { type: "send"; data: string }
  | { type: "close"; code: number; reason: string };

/** What the renderer holds of a socket main opened for it. */
export interface MeshPeerSocketHandle {
  send(data: string): void;
  close(code: number, reason: string): void;
}
