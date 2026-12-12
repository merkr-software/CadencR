import { X509Certificate } from "node:crypto";
import { isIP } from "node:net";
import type { Certificate, Session } from "electron";

/** A machine's certificate as the local service lists it: where, and which one. */
export interface PeerPin {
  /** `https://host[:port]`. */
  origin: string;
  /** Lower-case host name or IP literal (no IPv6 brackets). */
  host: string;
  /** Upper-case SHA-256 fingerprint, `AB:CD:…`. */
  fingerprint: string;
}

export type PinVerdict = "accept" | "reject" | "default";

/** What a new pin list changes in what the session already trusts. */
export type TrustChange = "none" | "added" | "retired";

/** No mesh is this large; a longer list is not one the service built. */
const MAX_PINS = 256;
const FINGERPRINT = /^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/;

let currentPins: readonly PeerPin[] = [];
let pinnedSession: Session | null = null;

function pinHost(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

/** Whether `fingerprint` is a SHA-256 certificate fingerprint, `AB:CD:…` (any case). */
export function isPeerFingerprint(fingerprint: string): boolean {
  return FINGERPRINT.test(fingerprint.toUpperCase());
}

/** One machine URL with its fingerprint, checked: an https origin and a SHA-256 fingerprint. */
export function parsePeerPin(url: string, fingerprint: string): PeerPin {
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
  return {
    origin: parsed.origin,
    host: pinHost(parsed.hostname),
    fingerprint: fingerprint.toUpperCase(),
  };
}

/** A bounded list: a longer one is not a mesh the service describes. */
export function boundedPins(pins: readonly PeerPin[]): readonly PeerPin[] {
  if (pins.length > MAX_PINS) throw new Error("Too many machine certificate pins.");
  return pins;
}

/**
 * What to do with a certificate Chromium is verifying. A host no machine
 * advertises gets Chromium's own verdict, untouched. For a machine's host the
 * certificate is accepted when its fingerprint is one pinned for that host.
 * Electron's verify hook sees the host, not the port, and the network service
 * caches its verdict per host: two machines behind one host (two installs on
 * one computer) share their pins, either certificate passing on both ports.
 * The origin allowlist (`isPinnedPeerUrl`) stays exact. Otherwise an IP
 * literal is refused; a DNS name (a tunnel, which terminates TLS with its own
 * certificate) keeps Chromium's verdict, the web PKI, as the service's own
 * peer calls do.
 */
export function verifyPeerCertificate(
  pins: readonly PeerPin[],
  hostname: string,
  fingerprint: string | null,
): PinVerdict {
  const host = pinHost(hostname);
  const forHost = pins.filter((pin) => pin.host === host);
  if (forHost.length === 0) return "default";
  if (fingerprint !== null && forHost.some((pin) => pin.fingerprint === fingerprint)) {
    return "accept";
  }
  return isIP(host) === 0 ? "default" : "reject";
}

/** Whether `rawUrl` (http, https, ws or wss) goes to a pinned machine's origin. */
export function isPinnedPeerUrl(pins: readonly PeerPin[], rawUrl: string): boolean {
  // Every request of the app window asks: most, with no machine paired, stop here.
  if (pins.length === 0 || !URL.canParse(rawUrl)) return false;
  const url = new URL(rawUrl);
  if (url.protocol === "wss:") url.protocol = "https:";
  if (url.protocol !== "https:" || url.username || url.password) return false;
  return pins.some((pin) => pin.origin === url.origin);
}

/**
 * Whether a new list only adds trust (`added`: verdicts Chromium cached may
 * now be wrong refusals) or takes some away (`retired`: a connection already
 * verified may carry a certificate no longer pinned for its host). Compared
 * per host, as Chromium verifies: a machine moving to another address or port
 * with the same certificate retires nothing (the origin allowlist, read live,
 * already refuses the old origin).
 */
export function trustChange(previous: readonly PeerPin[], next: readonly PeerPin[]): TrustChange {
  const key = (pin: PeerPin): string => `${pin.host} ${pin.fingerprint}`;
  const nextKeys = new Set(next.map(key));
  const previousKeys = new Set(previous.map(key));
  if (previous.some((pin) => !nextKeys.has(key(pin)))) return "retired";
  return next.some((pin) => !previousKeys.has(key(pin))) ? "added" : "none";
}

/**
 * The certificate's SHA-256 fingerprint, `AB:CD:…`. A certificate that does
 * not parse has none: no pin matches it, and the verdict says so (refused for
 * an IP literal, Chromium's own otherwise).
 */
function certificateFingerprint(certificate: Certificate): string | null {
  try {
    return new X509Certificate(certificate.data).fingerprint256.toUpperCase();
  } catch (error) {
    console.warn("[mesh] a machine's certificate did not parse", { error });
    return null;
  }
}

/**
 * Trust exactly `next` from now on. A change resets the network service's
 * cached verdicts (installing the verify proc again does); taking trust away
 * also closes the session's connections, so none verified under the old list
 * stays in use. The renderer then reconnects to what is still pinned.
 */
export async function replacePeerPins(next: readonly PeerPin[]): Promise<void> {
  const change = trustChange(currentPins, next);
  currentPins = next;
  if (change === "none" || pinnedSession === null) return;
  pinnedSession.setCertificateVerifyProc(verifyRequest);
  if (change === "retired") await pinnedSession.closeAllConnections();
}

export function currentPeerPins(): readonly PeerPin[] {
  return currentPins;
}

const CHROMIUM_ACCEPT = 0;
const CHROMIUM_REJECT = -2;
const CHROMIUM_DEFAULT = -3;

function verifyRequest(
  request: { hostname: string; certificate: Certificate },
  callback: (verificationResult: number) => void,
): void {
  const verdict = verifyPeerCertificate(
    currentPins,
    request.hostname,
    certificateFingerprint(request.certificate),
  );
  callback(
    verdict === "accept"
      ? CHROMIUM_ACCEPT
      : verdict === "reject"
        ? CHROMIUM_REJECT
        : CHROMIUM_DEFAULT,
  );
}

/** Accept the mesh machines' self-signed certificates in the app's own session, and nothing else. */
export function installMeshPeerPinning(session: Session): void {
  pinnedSession = session;
  session.setCertificateVerifyProc(verifyRequest);
}
