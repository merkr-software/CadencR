import { desktopBridge } from "@/lib/desktop-bridge";
import type { WebSocketFactory, WebSocketLike } from "@/lib/ws-connection";
import type {
  MeshPeerFetchRequest,
  MeshPeerFetchResponse,
  MeshPeerSocketEvent,
  MeshPeerSocketHandle,
  MeshPeerSocketRequest,
} from "@/shared/mesh-peer-wire";

/**
 * How this client reaches one machine of the mesh over TLS. The desktop app
 * hands each call to its shell, naming the machine it is for; the shell
 * connects and checks the certificate pinned for that machine at that exact
 * origin before anything (a token) is sent. A browser (null here) calls the
 * machine itself and trusts its certificate as the user accepted it.
 */
export interface PeerTransport {
  fetch: typeof fetch;
  createSocket: WebSocketFactory;
}

type SendFetch = (id: string, request: MeshPeerFetchRequest) => Promise<MeshPeerFetchResponse>;
type OpenSocket = (
  request: MeshPeerSocketRequest,
  onEvent: (event: MeshPeerSocketEvent) => void,
) => MeshPeerSocketHandle;

/** Statuses whose answer carries no body (`Response` refuses one). */
const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([101, 103, 204, 205, 304]);

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("The request was aborted.", "AbortError");
}

function toResponse(answer: MeshPeerFetchResponse): Response {
  if (answer.status < 200 || answer.status > 599) {
    throw new TypeError(`Failed to fetch: the machine answered status ${answer.status}.`);
  }
  const body = NULL_BODY_STATUSES.has(answer.status) ? null : answer.body;
  return new Response(body, {
    status: answer.status,
    statusText: answer.statusText,
    headers: answer.headers,
  });
}

/**
 * A `fetch` to machine `nodeId` whose request goes through the desktop shell.
 * A failure reads as a browser's network failure (`TypeError: Failed to
 * fetch…`), with the shell's reason in its message; an abort as the signal's
 * reason.
 */
export function bridgedFetch(
  send: SendFetch,
  abort: (id: string) => void,
  nodeId: string,
): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const { signal } = request;
    const hasBody = request.method !== "GET" && request.method !== "HEAD";
    const body = hasBody ? new Uint8Array(await request.arrayBuffer()) : null;
    if (signal.aborted) throw abortReason(signal);
    // Unique across reloads: main keys a request by its window and this id.
    const id = crypto.randomUUID();
    let onAbort = (): void => undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => {
        abort(id);
        reject(abortReason(signal));
      };
    });
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      // Settles on the abort at once, whatever main is still doing.
      const answer = await Promise.race([
        send(id, {
          nodeId,
          url: request.url,
          method: request.method,
          headers: [...request.headers],
          body,
        }),
        aborted,
      ]);
      return toResponse(answer);
    } catch (error) {
      if (signal.aborted) throw abortReason(signal);
      if (error instanceof TypeError) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      throw new TypeError(`Failed to fetch: ${reason}`, { cause: error });
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  };
}

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

/** A browser `WebSocket`'s behaviour over a socket the desktop shell holds. */
export class BridgedPeerSocket extends EventTarget implements WebSocketLike {
  readyState = CONNECTING;
  private readonly handle: MeshPeerSocketHandle;

  constructor(open: OpenSocket, request: MeshPeerSocketRequest) {
    super();
    this.handle = open(request, (event) => this.receive(event));
  }

  send(data: string): void {
    if (this.readyState !== OPEN) {
      throw new DOMException("The machine socket is not open.", "InvalidStateError");
    }
    this.handle.send(data);
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState === CLOSING || this.readyState === CLOSED) return;
    this.readyState = CLOSING;
    this.handle.close(code, reason);
  }

  private receive(event: MeshPeerSocketEvent): void {
    switch (event.type) {
      case "open":
        this.readyState = OPEN;
        this.dispatchEvent(new Event("open"));
        return;
      case "message":
        this.dispatchEvent(new MessageEvent("message", { data: event.data }));
        return;
      case "error":
        // A browser's socket error says nothing more; the reason stays on the event.
        this.dispatchEvent(new ErrorEvent("error", { message: event.message }));
        return;
      case "close":
        this.readyState = CLOSED;
        this.dispatchEvent(
          new CloseEvent("close", {
            code: event.code,
            reason: event.reason,
            wasClean: event.wasClean,
          }),
        );
    }
  }
}

const shellTransports = new Map<string, PeerTransport>();

/**
 * The desktop shell's transport to machine `nodeId`, or null in a browser
 * (the machine is called directly). One per machine and page: Axios keeps an
 * adapter per `fetch` it is given.
 */
export function desktopPeerTransport(nodeId: string): PeerTransport | null {
  const { meshPeerFetch, abortMeshPeerFetch, openMeshPeerSocket } = desktopBridge;
  if (!meshPeerFetch || !abortMeshPeerFetch || !openMeshPeerSocket) return null;
  let transport = shellTransports.get(nodeId);
  if (transport === undefined) {
    transport = {
      fetch: bridgedFetch(meshPeerFetch, abortMeshPeerFetch, nodeId),
      createSocket: (url, protocols) =>
        new BridgedPeerSocket(openMeshPeerSocket, { nodeId, url, protocols: protocols ?? [] }),
    };
    shellTransports.set(nodeId, transport);
  }
  return transport;
}
