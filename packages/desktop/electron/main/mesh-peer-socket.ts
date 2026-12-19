import WebSocket from "ws";
import { z } from "zod";
import {
  PEER_SOCKET_CLOSE_ABNORMAL,
  PEER_SOCKET_CLOSE_NORMAL,
  type MeshPeerSocketCommand,
  type MeshPeerSocketEvent,
  type MeshPeerSocketRequest,
} from "../../src/shared/mesh-peer-wire";
import { currentPeerPins, pinnedPeerOrigin, type PeerPin } from "./mesh-peer-pins";
import type { PeerConnections } from "./mesh-peer-tls";

/** A socket's upgrade gives up after the same time a request does. */
const HANDSHAKE_TIMEOUT_MS = 20_000;
/** The subprotocol that carries a token, as the service reads it. */
const TOKEN_PROTOCOL_PREFIX = "cadencr-token.";

/** What the renderer may send on a socket's port. */
const meshPeerSocketCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("send"), data: z.string() }),
  z.object({ type: z.literal("close"), code: z.number().int(), reason: z.string() }),
]) satisfies z.ZodType<MeshPeerSocketCommand>;

/** The renderer's end of a socket main relays: Electron's `MessagePortMain`, or a test's fake. */
export interface PeerSocketPort {
  postMessage(message: MeshPeerSocketEvent): void;
  on(event: "message", listener: (message: { data: unknown }) => void): unknown;
  on(event: "close", listener: () => void): unknown;
  start(): void;
  close(): void;
}

export interface PeerSocketContext {
  connections: PeerConnections;
  launchToken: string | null | undefined;
  pins?: () => readonly PeerPin[];
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** A close code the renderer may send: normal, or one an application defines. */
function closeCode(code: number): number {
  return code === PEER_SOCKET_CLOSE_NORMAL || (code >= 3000 && code <= 4999)
    ? code
    : PEER_SOCKET_CLOSE_NORMAL;
}

/** The socket never opens: the renderer reads why, then an abnormal close, as a browser would. */
export function refusePeerSocket(port: PeerSocketPort, message: string): void {
  port.postMessage({ type: "error", message });
  port.postMessage({
    type: "close",
    code: PEER_SOCKET_CLOSE_ABNORMAL,
    reason: "",
    wasClean: false,
  });
  port.close();
}

function relayFrames(port: PeerSocketPort, socket: WebSocket, untrack: () => void): void {
  socket.on("open", () => port.postMessage({ type: "open", protocol: socket.protocol }));
  socket.on("message", (data: WebSocket.RawData, isBinary: boolean) => {
    const bytes = Array.isArray(data)
      ? Buffer.concat(data)
      : data instanceof ArrayBuffer
        ? Buffer.from(data)
        : data;
    port.postMessage({
      type: "message",
      data: isBinary ? new Uint8Array(bytes).buffer : bytes.toString("utf8"),
    });
  });
  socket.on("error", (error: Error) => port.postMessage({ type: "error", message: error.message }));
  socket.on("close", (code: number, reason: Buffer) => {
    untrack();
    port.postMessage({
      type: "close",
      code,
      reason: reason.toString("utf8"),
      wasClean: code !== PEER_SOCKET_CLOSE_ABNORMAL,
    });
    port.close();
  });
}

function relayCommands(port: PeerSocketPort, socket: WebSocket): void {
  port.on("message", ({ data }) => {
    const command = meshPeerSocketCommandSchema.safeParse(data);
    if (!command.success) {
      port.postMessage({ type: "error", message: "Unexpected socket command from the window." });
      socket.terminate();
      return;
    }
    if (command.data.type === "send") {
      if (socket.readyState === WebSocket.OPEN) socket.send(command.data.data);
      return;
    }
    try {
      socket.close(closeCode(command.data.code), command.data.reason);
    } catch (error) {
      // A reason over 123 bytes once encoded: closed all the same, without it.
      port.postMessage({ type: "error", message: messageOf(error) });
      socket.close(PEER_SOCKET_CLOSE_NORMAL);
    }
  });
  // The window went away (reload, close): nothing reads this socket any more.
  port.on("close", () => socket.terminate());
}

/**
 * A WebSocket to the paired machine `request.nodeId`, opened by main over a
 * connection to exactly one of its origins whose certificate main verified
 * for that machine, and relayed to the
 * renderer over `port`. It sends no Origin (a machine admits a client without
 * a page on the device token its subprotocol carries) and never the launch
 * credential as a subprotocol.
 */
export function relayPeerSocket(
  port: PeerSocketPort,
  request: MeshPeerSocketRequest,
  context: PeerSocketContext,
): void {
  const pins = (context.pins ?? currentPeerPins)();
  const origin = pinnedPeerOrigin(pins, request.nodeId, request.url, "wss:");
  if (origin === null) {
    refusePeerSocket(port, "This address is not one of a paired machine.");
    return;
  }
  const address = { nodeId: request.nodeId, origin };
  const launchProtocol = context.launchToken
    ? `${TOKEN_PROTOCOL_PREFIX}${context.launchToken}`
    : null;
  let socket: WebSocket;
  try {
    socket = new WebSocket(
      request.url,
      request.protocols.filter((protocol) => protocol !== launchProtocol),
      {
        agent: context.connections.agent(address),
        handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
        perMessageDeflate: false,
        followRedirects: false,
      },
    );
  } catch (error) {
    // A malformed subprotocol, as a browser's constructor refuses it.
    refusePeerSocket(port, messageOf(error));
    return;
  }
  relayFrames(port, socket, context.connections.track(address, socket));
  relayCommands(port, socket);
  port.start();
}
