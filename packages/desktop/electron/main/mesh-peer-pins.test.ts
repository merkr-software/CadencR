import { describe, expect, it, vi } from "vitest";
import {
  boundedPins,
  currentPeerPins,
  onPeerTrustRetired,
  parsePeerPin,
  peerKey,
  pinnedPeerOrigin,
  replacePeerPins,
  retiredPeers,
  verifyPeerCertificate,
} from "./mesh-peer-pins";

const BOX = Array.from({ length: 32 }, (_, index) => (index + 16).toString(16).toUpperCase()).join(
  ":",
);
const OTHER = Array.from({ length: 32 }, () => "AB").join(":");

/** A pin of machine `nodeId`, whose address it stated itself unless `relayed`. */
const pin = (url: string, fingerprint = BOX, nodeId = "box", relayed = false) =>
  parsePeerPin(url, fingerprint, { nodeId, publicPki: !relayed });
const key = (origin: string, nodeId = "box") => peerKey({ nodeId, origin });
const at = (origin: string, nodeId = "box") => ({ nodeId, origin });

describe("parsePeerPin", () => {
  it("keeps https origins with SHA-256 fingerprints, normalized, with their machine", () => {
    expect([
      pin("https://10.0.0.5:5004", BOX.toLowerCase()),
      pin("https://Box.Tail.ts.net:5004/", BOX, "box", true),
      pin("https://[fd00::5]:5004"),
    ]).toEqual([
      {
        nodeId: "box",
        origin: "https://10.0.0.5:5004",
        host: "10.0.0.5",
        fingerprint: BOX,
        publicPki: true,
      },
      {
        nodeId: "box",
        origin: "https://box.tail.ts.net:5004",
        host: "box.tail.ts.net",
        fingerprint: BOX,
        publicPki: false,
      },
      {
        nodeId: "box",
        origin: "https://[fd00::5]:5004",
        host: "fd00::5",
        fingerprint: BOX,
        publicPki: true,
      },
    ]);
  });

  it.each([
    ["http://10.0.0.5:5004", BOX, "box"],
    ["https://user:pw@10.0.0.5:5004", BOX, "box"],
    ["https://10.0.0.5:5004/api", BOX, "box"],
    ["not a url", BOX, "box"],
    ["https://10.0.0.5:5004", "AB:CD", "box"],
    ["https://10.0.0.5:5004", BOX, ""],
  ])("refuses %s with %s for %j", (url, fingerprint, nodeId) => {
    expect(() => parsePeerPin(url, fingerprint, { nodeId, publicPki: true })).toThrow();
  });

  it("refuses an unbounded list", () => {
    expect(() => boundedPins(Array.from({ length: 257 }, () => pin("https://a")))).toThrow();
  });
});

describe("retiredPeers", () => {
  const a = pin("https://10.0.0.5:5004");
  const b = pin("https://10.0.0.5:5005", OTHER, "mini");

  it("retires a machine's origin that loses a certificate, and only that one", () => {
    expect(retiredPeers([a], [a])).toEqual(new Set());
    expect(retiredPeers([a], [a, b])).toEqual(new Set());
    expect(retiredPeers([a, b], [a])).toEqual(new Set([key("https://10.0.0.5:5005", "mini")]));
    // Same origin, new certificate: the old one is no longer trusted there.
    expect(retiredPeers([a, b], [pin("https://10.0.0.5:5004", OTHER), b])).toEqual(
      new Set([key("https://10.0.0.5:5004")]),
    );
  });

  it("retires the old port of a machine that moved, not its host's other machine", () => {
    expect(retiredPeers([a, b], [pin("https://10.0.0.5:6004"), b])).toEqual(
      new Set([key("https://10.0.0.5:5004")]),
    );
  });

  it("retires an origin that now belongs to another machine", () => {
    expect(retiredPeers([a], [pin("https://10.0.0.5:5004", BOX, "mini")])).toEqual(
      new Set([key("https://10.0.0.5:5004")]),
    );
  });

  it("retires a tunnel whose address a relay now states, not one that only gains the web PKI", () => {
    const tunnel = pin("https://box.ts.net");
    const relayed = pin("https://box.ts.net", BOX, "box", true);
    expect(retiredPeers([tunnel], [relayed])).toEqual(new Set([key("https://box.ts.net")]));
    expect(retiredPeers([relayed], [tunnel])).toEqual(new Set());
  });
});

describe("replacePeerPins", () => {
  it("tells the listeners which machines' origins it retired, and nothing when trust only grows", () => {
    const retired = vi.fn();
    const stop = onPeerTrustRetired(retired);
    replacePeerPins([pin("https://10.0.0.5:5004")]);
    replacePeerPins([pin("https://10.0.0.5:5004"), pin("https://10.0.0.5:5005", OTHER, "mini")]);
    expect(retired).not.toHaveBeenCalled();

    replacePeerPins([pin("https://10.0.0.5:5005", OTHER, "mini")]);
    expect(retired).toHaveBeenCalledWith(new Set([key("https://10.0.0.5:5004")]));
    replacePeerPins([]);
    expect(retired).toHaveBeenLastCalledWith(new Set([key("https://10.0.0.5:5005", "mini")]));
    expect(currentPeerPins()).toEqual([]);
    stop();
  });
});

describe("verifyPeerCertificate", () => {
  const pins = [
    pin("https://10.0.0.5:5004"),
    pin("https://10.0.0.5:5005", OTHER, "mini"),
    pin("https://box.tail.ts.net:5004"),
  ];
  const noWebPki = () => false;

  it("accepts each machine's certificate only at its own origin, port included", () => {
    expect(verifyPeerCertificate(pins, at("https://10.0.0.5:5004"), BOX, noWebPki)).toBe("accept");
    expect(verifyPeerCertificate(pins, at("https://10.0.0.5:5005", "mini"), OTHER, noWebPki)).toBe(
      "accept",
    );
    // Two machines behind one host: neither passes with the other's certificate.
    expect(verifyPeerCertificate(pins, at("https://10.0.0.5:5004"), OTHER, noWebPki)).toBe(
      "reject",
    );
    expect(verifyPeerCertificate(pins, at("https://10.0.0.5:5005", "mini"), BOX, noWebPki)).toBe(
      "reject",
    );
  });

  it("refuses a call for one machine at another's origin, even with that one's certificate", () => {
    // A relay listed "mini" at box's address: a call for mini never passes there on box's pin.
    const claimed = [...pins, pin("https://10.0.0.5:5004", OTHER, "mini", true)];
    expect(verifyPeerCertificate(claimed, at("https://10.0.0.5:5004", "mini"), BOX, noWebPki)).toBe(
      "reject",
    );
    expect(verifyPeerCertificate(pins, at("https://10.0.0.5:5004", "mini"), BOX, () => true)).toBe(
      "reject",
    );
  });

  it("refuses an origin no machine advertises or no certificate; reads any case", () => {
    expect(verifyPeerCertificate(pins, at("https://10.0.0.5:6000"), BOX, () => true)).toBe(
      "reject",
    );
    expect(verifyPeerCertificate(pins, at("https://10.0.0.5:5004"), null, () => true)).toBe(
      "reject",
    );
    expect(
      verifyPeerCertificate(pins, at("https://10.0.0.5:5004"), BOX.toLowerCase(), noWebPki),
    ).toBe("accept");
  });

  it("lets a tunnel's DNS name pass on the web PKI, never an IP address", () => {
    const origin = at("https://box.tail.ts.net:5004");
    expect(verifyPeerCertificate(pins, origin, OTHER, () => true)).toBe("accept");
    expect(verifyPeerCertificate(pins, origin, OTHER, noWebPki)).toBe("reject");
    expect(verifyPeerCertificate(pins, at("https://10.0.0.5:5004"), OTHER, () => true)).toBe(
      "reject",
    );
  });

  it("never lets the web PKI vouch for a DNS name a relay stated", () => {
    const relayed = [pin("https://box.tail.ts.net:5004", BOX, "box", true)];
    const origin = at("https://box.tail.ts.net:5004");
    expect(verifyPeerCertificate(relayed, origin, OTHER, () => true)).toBe("reject");
    // Its pinned certificate still passes there.
    expect(verifyPeerCertificate(relayed, origin, BOX, noWebPki)).toBe("accept");
  });

  it("matches IPv6 origins", () => {
    const v6 = [pin("https://[fd00::5]:5004")];
    expect(verifyPeerCertificate(v6, at("https://[fd00::5]:5004"), BOX, noWebPki)).toBe("accept");
    expect(verifyPeerCertificate(v6, at("https://[fd00::5]:5004"), OTHER, () => true)).toBe(
      "reject",
    );
  });
});

describe("pinnedPeerOrigin", () => {
  const pins = [pin("https://10.0.0.5:5004")];

  it("names the pinned origin of an https call or a wss socket to that machine", () => {
    expect(pinnedPeerOrigin(pins, "box", "https://10.0.0.5:5004/api/projects", "https:")).toBe(
      "https://10.0.0.5:5004",
    );
    expect(pinnedPeerOrigin(pins, "box", "wss://10.0.0.5:5004/ws", "wss:")).toBe(
      "https://10.0.0.5:5004",
    );
  });

  it("refuses another machine, other ports, other schemes, credentials and garbage", () => {
    expect(pinnedPeerOrigin(pins, "mini", "https://10.0.0.5:5004/api", "https:")).toBeNull();
    expect(pinnedPeerOrigin(pins, "box", "https://10.0.0.5:5005/api", "https:")).toBeNull();
    expect(pinnedPeerOrigin(pins, "box", "wss://10.0.0.5:5004/ws", "https:")).toBeNull();
    expect(pinnedPeerOrigin(pins, "box", "http://10.0.0.5:5004/api", "https:")).toBeNull();
    expect(pinnedPeerOrigin(pins, "box", "https://u:p@10.0.0.5:5004/api", "https:")).toBeNull();
    expect(pinnedPeerOrigin(pins, "box", "::nonsense", "https:")).toBeNull();
  });
});
