import { isIP } from "node:net";

/** A machine's certificate as the local service lists it: whose, where, and which one. */
export interface PeerPin {
  /** The machine's node id: a call names the machine it is for, never only an address. */
  nodeId: string;
  /** `https://host[:port]`. */
  origin: string;
  /** Lower-case host name or IP literal (no IPv6 brackets). */
  host: string;
  /** Upper-case SHA-256 fingerprint, `AB:CD:…`. */
  fingerprint: string;
  /**
   * The machine stated this address itself (its pairing code, its own sync),
   * not a relay: only then may a DNS name pass on the web PKI (a tunnel's
   * certificate), as the service's own calls allow.
   */
  publicPki: boolean;
}

/** Which machine at which origin: what a connection is opened, verified and retired for. */
export interface PeerAddress {
  nodeId: string;
  origin: string;
}

export type PinVerdict = "accept" | "reject";

/** No mesh is this large; a longer list is not one the service built. */
const MAX_PINS = 256;
const FINGERPRINT = /^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/;

let currentPins: readonly PeerPin[] = [];
const retireListeners = new Set<(peers: ReadonlySet<string>) => void>();

/** One key per machine and origin: two machines claiming one origin never share it. */
export function peerKey(address: PeerAddress): string {
  return `${address.nodeId} ${address.origin}`;
}

/** A URL host as pins hold it: lower case, IPv6 without its brackets. */
export function pinHost(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

/** Whether `fingerprint` is a SHA-256 certificate fingerprint, `AB:CD:…` (any case). */
export function isPeerFingerprint(fingerprint: string): boolean {
  return FINGERPRINT.test(fingerprint.toUpperCase());
}

/** Where a machine's address comes from, and so whether the web PKI may vouch for it. */
export interface PinSource {
  nodeId: string;
  publicPki: boolean;
}

/** One machine URL with its fingerprint, checked: an https origin and a SHA-256 fingerprint. */
export function parsePeerPin(url: string, fingerprint: string, source: PinSource): PeerPin {
  if (!URL.canParse(url)) throw new Error("A machine certificate pin must name an https origin.");
  const parsed = new URL(url);
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error("A machine certificate pin must name an https origin.");
  }
  if (!isPeerFingerprint(fingerprint)) throw new Error("Invalid machine certificate fingerprint.");
  if (!source.nodeId) throw new Error("A machine certificate pin must name its machine.");
  return {
    nodeId: source.nodeId,
    origin: parsed.origin,
    host: pinHost(parsed.hostname),
    fingerprint: fingerprint.toUpperCase(),
    publicPki: source.publicPki,
  };
}

/** A bounded list: a longer one is not a mesh the service describes. */
export function boundedPins(pins: readonly PeerPin[]): readonly PeerPin[] {
  if (pins.length > MAX_PINS) throw new Error("Too many machine certificate pins.");
  return pins;
}

/** Whether `pin` is one of `address`'s: same machine, same origin (port included). */
function pinnedFor(pin: PeerPin, address: PeerAddress): boolean {
  return pin.nodeId === address.nodeId && pin.origin === address.origin;
}

/**
 * The pinned origin (`https://host[:port]`) of machine `nodeId` that `rawUrl`
 * goes to, when its scheme is `scheme` (a socket's `wss:` reads as its https
 * origin); null for any other URL, one with credentials, or an origin not
 * pinned for that very machine.
 */
export function pinnedPeerOrigin(
  pins: readonly PeerPin[],
  nodeId: string,
  rawUrl: string,
  scheme: "https:" | "wss:",
): string | null {
  if (!URL.canParse(rawUrl)) return null;
  const url = new URL(rawUrl);
  if (url.protocol !== scheme || url.username || url.password) return null;
  url.protocol = "https:";
  const { origin } = url;
  return pins.some((pin) => pinnedFor(pin, { nodeId, origin })) ? origin : null;
}

/**
 * What a TLS connection to machine `address.nodeId` at `address.origin` may
 * carry on with, before anything is sent there. Exact machine and origin,
 * port included: the certificate's fingerprint must be one pinned for that
 * machine at that origin, so two machines behind one host (two installs on
 * one computer), or one claiming another's address, each pass only with
 * their own certificate. An origin not pinned for that machine is refused.
 * Otherwise an IP literal is refused; a DNS name (a tunnel, which terminates
 * TLS with its own certificate) passes when the web PKI vouches for that name
 * (`publiclyTrusted`), only for an address the machine stated itself: a
 * relay's word never lets a public certificate stand in for the pin.
 */
export function verifyPeerCertificate(
  pins: readonly PeerPin[],
  address: PeerAddress,
  fingerprint: string | null,
  publiclyTrusted: () => boolean,
): PinVerdict {
  const forPeer = pins.filter((pin) => pinnedFor(pin, address));
  if (forPeer.length === 0) return "reject";
  const presented = fingerprint?.toUpperCase();
  if (forPeer.some((pin) => pin.fingerprint === presented)) return "accept";
  const tunnel = forPeer.some((pin) => pin.publicPki && isIP(pin.host) === 0);
  return tunnel && publiclyTrusted() ? "accept" : "reject";
}

/**
 * The machines and origins (`peerKey`) whose trust `next` narrows: no longer
 * pinned, no longer with one of their certificates, or no longer allowed the
 * web PKI. Their connections were verified under a trust that is gone. One
 * that only gains trust, and every other, keeps its connections: nothing
 * caches a refusal.
 */
export function retiredPeers(
  previous: readonly PeerPin[],
  next: readonly PeerPin[],
): ReadonlySet<string> {
  const kept = (pin: PeerPin): boolean =>
    next.some(
      (other) =>
        pinnedFor(other, pin) &&
        other.fingerprint === pin.fingerprint &&
        (other.publicPki || !pin.publicPki),
    );
  return new Set(previous.filter((pin) => !kept(pin)).map(peerKey));
}

/**
 * Trust exactly `next` from now on. Connections are verified against the
 * live list when they open; those of a retired machine and origin (open
 * sockets, pooled connections) are closed through the listeners, and the
 * renderer reconnects to what is still pinned.
 */
export function replacePeerPins(next: readonly PeerPin[]): void {
  const retired = retiredPeers(currentPins, next);
  currentPins = next;
  if (retired.size === 0) return;
  for (const listener of retireListeners) listener(retired);
}

export function currentPeerPins(): readonly PeerPin[] {
  return currentPins;
}

/** Called with the retired `peerKey`s each time the pins narrow; returns its removal. */
export function onPeerTrustRetired(listener: (peers: ReadonlySet<string>) => void): () => void {
  retireListeners.add(listener);
  return () => retireListeners.delete(listener);
}
