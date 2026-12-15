import https from "node:https";
import type { IncomingMessage } from "node:http";
import type { Readable } from "node:stream";
import zlib from "node:zlib";
import type { MeshPeerFetchRequest, MeshPeerFetchResponse } from "../../src/shared/mesh-peer-wire";
import { currentPeerPins, pinnedPeerOrigin, type PeerPin } from "./mesh-peer-pins";
import type { PeerConnections } from "./mesh-peer-tls";

/** Bounds what one answer may hold in main's memory, decoded; far above any mesh API answer. */
const MAX_ANSWER_BYTES = 128 * 1024 * 1024;
/** A machine silent this long in the middle of an answer is gone (the renderer gives up sooner). */
const IDLE_REQUEST_TIMEOUT_MS = 60_000;
/** What main decodes: the remote listener compresses its answers with these. */
const ACCEPT_ENCODING = "br, gzip, deflate";

/**
 * Headers the connection decides, or that never go to another machine: the
 * page's Origin (a machine admits a client without a page on its device
 * token alone) and a custom tab's own credential.
 */
const DROPPED_HEADERS: ReadonlySet<string> = new Set([
  "accept-encoding",
  "connection",
  "content-length",
  "cookie",
  "host",
  "keep-alive",
  "origin",
  "proxy-authorization",
  "transfer-encoding",
  "upgrade",
  "x-cadencr-plugin-token",
]);

/** Answer headers that describe the bytes on the wire, not the decoded body the renderer gets. */
const WIRE_HEADERS: ReadonlySet<string> = new Set(["content-encoding", "content-length"]);

/**
 * What goes to the machine: the renderer's headers, its device token for that
 * machine included, but never the launch credential of the local service.
 */
export function peerRequestHeaders(
  headers: ReadonlyArray<readonly [string, string]>,
  launchToken: string | null | undefined,
): Record<string, string> {
  const sent: Record<string, string> = { "accept-encoding": ACCEPT_ENCODING };
  for (const [name, value] of headers) {
    const key = name.toLowerCase();
    if (DROPPED_HEADERS.has(key)) continue;
    if (key === "x-cadencr-token" && launchToken && value === launchToken) continue;
    sent[key] = value;
  }
  return sent;
}

export interface PeerRequestContext {
  connections: PeerConnections;
  launchToken: string | null | undefined;
  signal?: AbortSignal;
  pins?: () => readonly PeerPin[];
}

/** Answers that carry no body, whatever their headers say. */
const BODILESS_STATUSES: ReadonlySet<number> = new Set([204, 304]);

/**
 * The answer's bytes as the machine meant them: decoded when compressed,
 * never decoded when there is nothing to decode (HEAD, 204, 304). An
 * encoding main did not ask for is refused rather than handed over raw.
 */
function decoded(incoming: IncomingMessage, method: string): Readable {
  const encoding = incoming.headers["content-encoding"]?.trim().toLowerCase() ?? "identity";
  if (method === "HEAD" || BODILESS_STATUSES.has(incoming.statusCode ?? 0)) return incoming;
  switch (encoding) {
    case "identity":
    case "":
      return incoming;
    case "br":
      return incoming.pipe(zlib.createBrotliDecompress());
    case "gzip":
      return incoming.pipe(zlib.createGunzip());
    case "deflate":
      return incoming.pipe(zlib.createInflate());
    default:
      throw new Error(`The machine answered in an encoding it was not asked for: ${encoding}.`);
  }
}

/** The decoded body, in one buffer the IPC clone can take as is. */
function readAnswer(
  incoming: IncomingMessage,
  method: string,
  origin: string,
): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    const body = decoded(incoming, method);
    const chunks: Buffer[] = [];
    let size = 0;
    let received = 0;
    incoming.on("data", (chunk: Buffer) => {
      received += chunk.length;
    });
    body.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_ANSWER_BYTES) {
        body.destroy(new Error(`The machine at ${origin} sent too large an answer.`));
        return;
      }
      chunks.push(chunk);
    });
    incoming.on("error", reject);
    body.on("error", (error) => {
      // A failed decoder leaves the answer paused: free its connection.
      incoming.destroy();
      // An empty body tagged as compressed decodes to nothing, not to an error.
      if (received === 0 && body !== incoming) resolve(new Uint8Array(0));
      else reject(error);
    });
    body.on("end", () => {
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      resolve(bytes);
    });
  });
}

function answerHeaders(incoming: IncomingMessage): Array<[string, string]> {
  const headers: Array<[string, string]> = [];
  const raw = incoming.rawHeaders;
  for (let index = 0; index + 1 < raw.length; index += 2) {
    const name = raw[index] ?? "";
    if (!WIRE_HEADERS.has(name.toLowerCase())) headers.push([name, raw[index + 1] ?? ""]);
  }
  return headers;
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("The request was aborted.", "AbortError");
}

/**
 * One call to the paired machine `request.nodeId`, over a connection to
 * exactly one of its origins whose certificate main verified for that machine
 * (`connectPeer`). A redirect is answered as is, never followed: the device
 * token goes to the machine and origin it was meant for only. An abort
 * settles at once, even while the connection is still being opened.
 */
export function sendPeerRequest(
  request: MeshPeerFetchRequest,
  context: PeerRequestContext,
): Promise<MeshPeerFetchResponse> {
  const pins = (context.pins ?? currentPeerPins)();
  const origin = pinnedPeerOrigin(pins, request.nodeId, request.url, "https:");
  if (origin === null) {
    return Promise.reject(new Error("This address is not one of a paired machine."));
  }
  const { signal } = context;
  if (signal?.aborted) return Promise.reject(abortError(signal));
  return new Promise((resolve, reject) => {
    const outgoing = https.request(request.url, {
      method: request.method,
      headers: peerRequestHeaders(request.headers, context.launchToken),
      agent: context.connections.agent({ nodeId: request.nodeId, origin }),
    });
    const onAbort = (): void => {
      if (signal) reject(abortError(signal));
      outgoing.destroy();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const settle = (): void => signal?.removeEventListener("abort", onAbort);
    outgoing.setTimeout(IDLE_REQUEST_TIMEOUT_MS, () =>
      outgoing.destroy(new Error(`The machine at ${origin} stopped answering.`)),
    );
    outgoing.on("error", (error) => {
      settle();
      reject(error);
    });
    outgoing.on("response", (incoming) => {
      const answer = (): Promise<Uint8Array<ArrayBuffer>> => {
        try {
          return readAnswer(incoming, request.method, origin);
        } catch (error) {
          incoming.destroy();
          return Promise.reject(error);
        }
      };
      answer().then(
        (body) => {
          settle();
          resolve({
            status: incoming.statusCode ?? 0,
            statusText: incoming.statusMessage ?? "",
            headers: answerHeaders(incoming),
            body,
          });
        },
        (error: unknown) => {
          settle();
          reject(error);
        },
      );
    });
    const { body } = request;
    outgoing.end(
      body === null ? undefined : Buffer.from(body.buffer, body.byteOffset, body.byteLength),
    );
  });
}
