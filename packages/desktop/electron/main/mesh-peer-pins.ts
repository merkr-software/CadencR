import { X509Certificate } from "node:crypto";
import { isIP } from "node:net";
import type { Certificate, Session } from "electron";

/** A machine's certificate as the renderer handed it over: where, and which one. */
export interface PeerPin {
  /** `https://host[:port]`. */
  origin: string;
  /** Lower-case host name or IP literal (no IPv6 brackets). */
  host: string;
  /** Upper-case SHA-256 fingerprint, `AB:CD:…`. */
  fingerprint: string;
}

export type PinVerdict = "accept" | "reject" | "default";

/** No mesh is this large; a longer list is not one the renderer built. */
const MAX_PINS = 256;
const FINGERPRINT = /^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/;

let currentPins: readonly PeerPin[] = [];

function pinHost(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

function parsePin(raw: unknown): PeerPin {
  if (typeof raw !== "object" || raw === null) throw new Error("Invalid machine certificate pin.");
  const { url, fingerprint } = raw as { url?: unknown; fingerprint?: unknown };
  if (typeof url !== "string" || typeof fingerprint !== "string") {
    throw new Error("Invalid machine certificate pin.");
  }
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
  const normalized = fingerprint.toUpperCase();
  if (!FINGERPRINT.test(normalized)) throw new Error("Invalid machine certificate fingerprint.");
  return { origin: parsed.origin, host: pinHost(parsed.hostname), fingerprint: normalized };
}

/** The renderer's pins, checked: https origins and SHA-256 fingerprints only. */
export function parsePeerPins(raw: unknown): PeerPin[] {
  if (!Array.isArray(raw) || raw.length > MAX_PINS) {
    throw new Error("Expected a list of machine certificate pins.");
  }
  return raw.map(parsePin);
}

/**
 * What to do with a certificate Chromium is verifying. A host no machine
 * advertises gets Chromium's own verdict, untouched. For a machine's host the
 * certificate is accepted when its fingerprint is one pinned for that host.
 * The verify hook sees the host, not the port, so two machines behind one
 * host (two installs on one computer) share their pins: either pinned
 * certificate is accepted on both ports. Otherwise an IP literal is refused; a DNS name (a tunnel,
 * which terminates TLS with its own certificate) keeps Chromium's verdict,
 * the web PKI, as the service's own peer calls do.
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

export function setPeerPins(raw: unknown): void {
  currentPins = parsePeerPins(raw);
}

export function currentPeerPins(): readonly PeerPin[] {
  return currentPins;
}

const CHROMIUM_ACCEPT = 0;
const CHROMIUM_REJECT = -2;
const CHROMIUM_DEFAULT = -3;

/** Accept the mesh machines' self-signed certificates in the app's own session, and nothing else. */
export function installMeshPeerPinning(session: Session): void {
  session.setCertificateVerifyProc((request, callback) => {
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
  });
}
