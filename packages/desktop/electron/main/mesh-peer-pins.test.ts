import type { Session } from "electron";
import { describe, expect, it, vi } from "vitest";
import {
  boundedPins,
  currentPeerPins,
  installMeshPeerPinning,
  isPinnedPeerUrl,
  parsePeerPin,
  replacePeerPins,
  trustChange,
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

describe("trustChange", () => {
  const a = pin("https://10.0.0.5:5004");
  const b = pin("https://10.0.0.5:5005", OTHER);

  it("tells an addition from a retirement", () => {
    expect(trustChange([a], [a])).toBe("none");
    expect(trustChange([a], [a, b])).toBe("added");
    expect(trustChange([a, b], [a])).toBe("retired");
    // Same origin, new certificate: the old one is no longer trusted.
    expect(trustChange([a], [pin("https://10.0.0.5:5004", OTHER)])).toBe("retired");
  });

  it("retires nothing when a machine only moves address or port with its certificate", () => {
    // Every other connection of the session (the local service's sockets) stays up.
    expect(trustChange([a], [pin("https://10.0.0.5:6004")])).toBe("none");
    expect(trustChange([a, pin("https://10.0.0.7:5004")], [a])).toBe("retired");
  });
});

describe("replacePeerPins", () => {
  function fakeSession() {
    return {
      setCertificateVerifyProc: vi.fn(),
      closeAllConnections: vi.fn(() => Promise.resolve()),
    };
  }

  it("resets cached verdicts on a change and closes connections when trust is taken away", async () => {
    const session = fakeSession();
    installMeshPeerPinning(session as unknown as Session);
    expect(session.setCertificateVerifyProc).toHaveBeenCalledTimes(1);

    await replacePeerPins([pin("https://10.0.0.5:5004")]);
    expect(session.setCertificateVerifyProc).toHaveBeenCalledTimes(2);
    expect(session.closeAllConnections).not.toHaveBeenCalled();

    await replacePeerPins([pin("https://10.0.0.5:5004")]);
    expect(session.setCertificateVerifyProc).toHaveBeenCalledTimes(2);

    await replacePeerPins([]);
    expect(session.setCertificateVerifyProc).toHaveBeenCalledTimes(3);
    expect(session.closeAllConnections).toHaveBeenCalledTimes(1);
    expect(currentPeerPins()).toEqual([]);
  });
});

describe("verifyPeerCertificate", () => {
  const pins = [pin("https://10.0.0.5:5004"), pin("https://box.tail.ts.net:5004")];

  it("leaves every host no machine advertises to Chromium", () => {
    expect(verifyPeerCertificate(pins, "github.com", OTHER)).toBe("default");
    expect(verifyPeerCertificate([], "10.0.0.5", BOX)).toBe("default");
  });

  it("accepts a machine's own pinned certificate", () => {
    expect(verifyPeerCertificate(pins, "10.0.0.5", BOX)).toBe("accept");
    expect(verifyPeerCertificate(pins, "BOX.tail.ts.net", BOX)).toBe("accept");
  });

  it("refuses another certificate at a machine's IP address", () => {
    expect(verifyPeerCertificate(pins, "10.0.0.5", OTHER)).toBe("reject");
    expect(verifyPeerCertificate(pins, "10.0.0.5", null)).toBe("reject");
  });

  it("lets a tunnel's DNS name fall back to the web PKI", () => {
    expect(verifyPeerCertificate(pins, "box.tail.ts.net", OTHER)).toBe("default");
  });

  it("matches IPv6 literals with or without brackets", () => {
    const v6 = [pin("https://[fd00::5]:5004")];
    expect(verifyPeerCertificate(v6, "[fd00::5]", BOX)).toBe("accept");
    expect(verifyPeerCertificate(v6, "fd00::5", OTHER)).toBe("reject");
  });
});

describe("isPinnedPeerUrl", () => {
  const pins = [pin("https://10.0.0.5:5004")];

  it("recognizes the pinned origin over https and wss", () => {
    expect(isPinnedPeerUrl(pins, "https://10.0.0.5:5004/api/projects")).toBe(true);
    expect(isPinnedPeerUrl(pins, "wss://10.0.0.5:5004/ws")).toBe(true);
  });

  it("refuses other ports, plain http, credentials and garbage", () => {
    expect(isPinnedPeerUrl(pins, "https://10.0.0.5:5005/api/projects")).toBe(false);
    expect(isPinnedPeerUrl(pins, "http://10.0.0.5:5004/api/projects")).toBe(false);
    expect(isPinnedPeerUrl(pins, "https://u:p@10.0.0.5:5004/api")).toBe(false);
    expect(isPinnedPeerUrl(pins, "::nonsense")).toBe(false);
  });
});
