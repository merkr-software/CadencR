import https from "node:https";
import { isIP } from "node:net";
import { PassThrough, type Duplex } from "node:stream";
import tls, { type ConnectionOptions, type SecureContext, type TLSSocket } from "node:tls";
import { currentPeerPins, pinHost, verifyPeerCertificate, type PeerPin } from "./mesh-peer-pins";

/** A machine that does not finish its handshake in this time is out of reach. */
const CONNECT_TIMEOUT_MS = 10_000;
/** Connections at once to one machine, as a browser allows one host. */
const MAX_SOCKETS_PER_ORIGIN = 6;
/** An idle pooled connection closes after this; a sleeping machine leaves none dead. */
const IDLE_SOCKET_TIMEOUT_MS = 30_000;

/** A machine presented a certificate that is not the one pinned for that origin. */
export class PeerCertificateError extends Error {
  constructor(origin: string) {
    super(`The machine at ${origin} presented a certificate that is not the one paired for it.`);
    this.name = "PeerCertificateError";
  }
}

type Connect = (options: ConnectionOptions) => TLSSocket;

let webPki: SecureContext | null = null;

/**
 * The roots a tunnel's public certificate may chain to (Node's bundle and the
 * system's), parsed once: building a context from them takes milliseconds.
 */
function webPkiContext(): SecureContext {
  webPki ??= tls.createSecureContext({
    ca: [...new Set([...tls.getCACertificates("bundled"), ...tls.getCACertificates("system")])],
  });
  return webPki;
}

function endpoint(origin: string): { host: string; port: number } {
  const url = new URL(origin);
  return { host: pinHost(url.hostname), port: Number(url.port || 443) };
}

/**
 * A TLS connection to exactly `origin` (host and port), handed over only once
 * its certificate passed `verifyPeerCertificate` against the pins as they are
 * when the handshake ends: nothing is written to the machine before that.
 */
export function connectPeer(
  origin: string,
  pins: () => readonly PeerPin[] = currentPeerPins,
  connect: Connect = tls.connect,
): Promise<TLSSocket> {
  const { host, port } = endpoint(origin);
  const named = isIP(host) === 0;
  return new Promise((resolve, reject) => {
    const socket = connect({
      host,
      port,
      servername: named ? host : undefined,
      // Checked below, per origin: a machine's certificate is self-signed.
      rejectUnauthorized: false,
      secureContext: named ? webPkiContext() : undefined,
      ALPNProtocols: ["http/1.1"],
    });
    const onConnectTimeout = (): void => {
      socket.destroy(new Error(`The machine at ${origin} did not answer in time.`));
    };
    socket.setTimeout(CONNECT_TIMEOUT_MS, onConnectTimeout);
    // Stays attached: an error between the hand-over and the HTTP client's
    // own listener destroys the socket, which that client then reports.
    socket.on("error", reject);
    socket.once("secureConnect", () => {
      // Detached with the timer: later idle timeouts belong to the pool and the request.
      socket.setTimeout(0, onConnectTimeout);
      const certificate = socket.getPeerCertificate();
      const verdict = verifyPeerCertificate(
        pins(),
        origin,
        certificate.fingerprint256 ?? null,
        () => socket.authorized && tls.checkServerIdentity(host, certificate) === undefined,
      );
      if (verdict === "accept") {
        resolve(socket);
        return;
      }
      const refusal = new PeerCertificateError(origin);
      socket.destroy();
      reject(refusal);
    });
  });
}

/** Keep-alive connections to one origin, each opened through `connectPeer`. */
class PinnedPeerAgent extends https.Agent {
  private retired = false;

  constructor(
    private readonly origin: string,
    private readonly pins: () => readonly PeerPin[],
  ) {
    super({
      keepAlive: true,
      maxSockets: MAX_SOCKETS_PER_ORIGIN,
      timeout: IDLE_SOCKET_TIMEOUT_MS,
    });
  }

  override createConnection(
    _options: unknown,
    callback?: (err: Error | null, stream: Duplex) => void,
  ): undefined {
    // The agent reads no stream with an error; the callback's type wants one.
    const fail = (error: Error): void => callback?.(error, new PassThrough().destroy());
    connectPeer(this.origin, this.pins).then(
      (socket) => {
        // Retired while the handshake ran: verified under a pin that is gone.
        if (this.retired) {
          socket.destroy();
          fail(new Error(`The pairing of the machine at ${this.origin} changed.`));
          return;
        }
        callback?.(null, socket);
      },
      (error: Error) => fail(error),
    );
    return undefined;
  }

  retire(): void {
    this.retired = true;
    this.destroy();
  }
}

/** Something to close when its origin's trust is retired: an open WebSocket. */
export interface PeerStream {
  terminate(): void;
}

/**
 * Every connection main holds to the machines of the mesh, by exact origin:
 * pooled HTTP connections and open sockets. Retiring an origin closes them
 * all and the next call opens (and verifies) a new connection.
 */
export class PeerConnections {
  private readonly agents = new Map<string, PinnedPeerAgent>();
  private readonly streams = new Map<string, Set<PeerStream>>();

  constructor(private readonly pins: () => readonly PeerPin[] = currentPeerPins) {}

  agent(origin: string): https.Agent {
    let agent = this.agents.get(origin);
    if (agent === undefined) {
      agent = new PinnedPeerAgent(origin, this.pins);
      this.agents.set(origin, agent);
    }
    return agent;
  }

  /** Close `stream` with its origin; returns the call to make once it closed by itself. */
  track(origin: string, stream: PeerStream): () => void {
    let streams = this.streams.get(origin);
    if (streams === undefined) {
      streams = new Set();
      this.streams.set(origin, streams);
    }
    streams.add(stream);
    return () => {
      streams.delete(stream);
      if (streams.size === 0 && this.streams.get(origin) === streams) this.streams.delete(origin);
    };
  }

  retire(origins: ReadonlySet<string>): void {
    for (const origin of origins) {
      this.agents.get(origin)?.retire();
      this.agents.delete(origin);
      const streams = this.streams.get(origin);
      this.streams.delete(origin);
      for (const stream of streams ?? []) stream.terminate();
    }
  }
}
