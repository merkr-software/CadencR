import { describe, expect, it, vi } from "vitest";
import {
  boundedPins,
  currentPeerPins,
  onPeerTrustRetired,
  parsePeerPin,
  pinnedPeerOrigin,
  replacePeerPins,
  retiredOrigins,
  verifyPeerCertificate,
} from "./mesh-peer-pins";

const BOX = Array.from({ length: 32 }, (_, index) => (index + 16).toString(16).toUpperCase()).join(
  ":",
);
const OTHER = Array.from({ length: 32 }, () => "AB").join(":");

const pin = (url: string, fingerprint = BOX) => parsePeerPin(url, fingerprint);

describe("parsePeerPin", () => {
  it("keeps https origins with SHA-256 fingerprints, normalized", () => {
    expect([
      pin("https://10.0.0.5:5004", BOX.toLowerCase()),
      pin("https://Box.Tail.ts.net:5004/"),
      pin("https://[fd00::5]:5004"),
    ]).toEqual([
      { origin: "https://10.0.0.5:5004", host: "10.0.0.5", fingerprint: BOX },
      { origin: "https://box.tail.ts.net:5004", host: "box.tail.ts.net", fingerprint: BOX },
      { origin: "https://[fd00::5]:5004", host: "fd00::5", fingerprint: BOX },
    ]);
  });

  it.each([
    ["http://10.0.0.5:5004", BOX],
    ["https://user:pw@10.0.0.5:5004", BOX],
    ["https://10.0.0.5:5004/api", BOX],
    ["not a url", BOX],
    ["https://10.0.0.5:5004", "AB:CD"],
  ])("refuses %s with %s", (url, fingerprint) => {
    expect(() => parsePeerPin(url, fingerprint)).toThrow();
  });

  it("refuses an unbounded list", () => {
    expect(() => boundedPins(Array.from({ length: 257 }, () => pin("https://a")))).toThrow();
  });
});

describe("retiredOrigins", () => {
  const a = pin("https://10.0.0.5:5004");
  const b = pin("https://10.0.0.5:5005", OTHER);

  it("retires an origin that loses a certificate, and only that origin", () => {
    expect(retiredOrigins([a], [a])).toEqual(new Set());
    expect(retiredOrigins([a], [a, b])).toEqual(new Set());
    expect(retiredOrigins([a, b], [a])).toEqual(new Set(["https://10.0.0.5:5005"]));
    // Same origin, new certificate: the old one is no longer trusted there.
    expect(retiredOrigins([a, b], [pin("https://10.0.0.5:5004", OTHER), b])).toEqual(
      new Set(["https://10.0.0.5:5004"]),
    );
  });

  it("retires the old port of a machine that moved, not its host's other machine", () => {
    expect(retiredOrigins([a, b], [pin("https://10.0.0.5:6004"), b])).toEqual(
      new Set(["https://10.0.0.5:5004"]),
    );
  });
});

describe("replacePeerPins", () => {
  it("tells the listeners which origins it retired, and nothing when trust only grows", () => {
    const retired = vi.fn();
    const stop = onPeerTrustRetired(retired);
    replacePeerPins([pin("https://10.0.0.5:5004")]);
    replacePeerPins([pin("https://10.0.0.5:5004"), pin("https://10.0.0.5:5005", OTHER)]);
    expect(retired).not.toHaveBeenCalled();

    replacePeerPins([pin("https://10.0.0.5:5005", OTHER)]);
    expect(retired).toHaveBeenCalledWith(new Set(["https://10.0.0.5:5004"]));
    replacePeerPins([]);
    expect(retired).toHaveBeenLastCalledWith(new Set(["https://10.0.0.5:5005"]));
    expect(currentPeerPins()).toEqual([]);
    stop();
  });
});

describe("verifyPeerCertificate", () => {
  const pins = [
    pin("https://10.0.0.5:5004"),
    pin("https://10.0.0.5:5005", OTHER),
    pin("https://box.tail.ts.net:5004"),
  ];
  const noWebPki = () => false;

  it("accepts each machine's certificate only at its own origin, port included", () => {
    expect(verifyPeerCertificate(pins, "https://10.0.0.5:5004", BOX, noWebPki)).toBe("accept");
    expect(verifyPeerCertificate(pins, "https://10.0.0.5:5005", OTHER, noWebPki)).toBe("accept");
    // Two machines behind one host: neither passes with the other's certificate.
    expect(verifyPeerCertificate(pins, "https://10.0.0.5:5004", OTHER, noWebPki)).toBe("reject");
    expect(verifyPeerCertificate(pins, "https://10.0.0.5:5005", BOX, noWebPki)).toBe("reject");
  });

  it("refuses an origin no machine advertises or no certificate; reads any case", () => {
    expect(verifyPeerCertificate(pins, "https://10.0.0.5:6000", BOX, () => true)).toBe("reject");
    expect(verifyPeerCertificate(pins, "https://10.0.0.5:5004", null, () => true)).toBe("reject");
    expect(verifyPeerCertificate(pins, "https://10.0.0.5:5004", BOX.toLowerCase(), noWebPki)).toBe(
      "accept",
    );
  });

  it("lets a tunnel's DNS name pass on the web PKI, never an IP address", () => {
    const origin = "https://box.tail.ts.net:5004";
    expect(verifyPeerCertificate(pins, origin, OTHER, () => true)).toBe("accept");
    expect(verifyPeerCertificate(pins, origin, OTHER, noWebPki)).toBe("reject");
    expect(verifyPeerCertificate(pins, "https://10.0.0.5:5004", OTHER, () => true)).toBe("reject");
  });

  it("matches IPv6 origins", () => {
    const v6 = [pin("https://[fd00::5]:5004")];
    expect(verifyPeerCertificate(v6, "https://[fd00::5]:5004", BOX, noWebPki)).toBe("accept");
    expect(verifyPeerCertificate(v6, "https://[fd00::5]:5004", OTHER, () => true)).toBe("reject");
  });
});

describe("pinnedPeerOrigin", () => {
  const pins = [pin("https://10.0.0.5:5004")];

  it("names the pinned origin of an https call or a wss socket", () => {
    expect(pinnedPeerOrigin(pins, "https://10.0.0.5:5004/api/projects", "https:")).toBe(
      "https://10.0.0.5:5004",
    );
    expect(pinnedPeerOrigin(pins, "wss://10.0.0.5:5004/ws", "wss:")).toBe("https://10.0.0.5:5004");
  });

  it("refuses other ports, other schemes, credentials and garbage", () => {
    expect(pinnedPeerOrigin(pins, "https://10.0.0.5:5005/api/projects", "https:")).toBeNull();
    expect(pinnedPeerOrigin(pins, "wss://10.0.0.5:5004/ws", "https:")).toBeNull();
    expect(pinnedPeerOrigin(pins, "http://10.0.0.5:5004/api/projects", "https:")).toBeNull();
    expect(pinnedPeerOrigin(pins, "https://u:p@10.0.0.5:5004/api", "https:")).toBeNull();
    expect(pinnedPeerOrigin(pins, "::nonsense", "https:")).toBeNull();
  });
});
