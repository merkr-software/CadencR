import { describe, expect, it } from "vitest";
import { isPinnedPeerUrl, parsePeerPins, verifyPeerCertificate } from "./mesh-peer-pins";

const BOX = Array.from({ length: 32 }, (_, index) => (index + 16).toString(16).toUpperCase()).join(
  ":",
);
const OTHER = Array.from({ length: 32 }, () => "AB").join(":");

describe("parsePeerPins", () => {
  it("keeps https origins with SHA-256 fingerprints, normalized", () => {
    expect(
      parsePeerPins([
        { url: "https://10.0.0.5:5004", fingerprint: BOX.toLowerCase() },
        { url: "https://Box.Tail.ts.net:5004/", fingerprint: BOX },
        { url: "https://[fd00::5]:5004", fingerprint: BOX },
      ]),
    ).toEqual([
      { origin: "https://10.0.0.5:5004", host: "10.0.0.5", fingerprint: BOX },
      { origin: "https://box.tail.ts.net:5004", host: "box.tail.ts.net", fingerprint: BOX },
      { origin: "https://[fd00::5]:5004", host: "fd00::5", fingerprint: BOX },
    ]);
  });

  it.each([
    [{ url: "http://10.0.0.5:5004", fingerprint: BOX }],
    [{ url: "https://user:pw@10.0.0.5:5004", fingerprint: BOX }],
    [{ url: "https://10.0.0.5:5004/api", fingerprint: BOX }],
    [{ url: "not a url", fingerprint: BOX }],
    [{ url: "https://10.0.0.5:5004", fingerprint: "AB:CD" }],
    [{ url: "https://10.0.0.5:5004" }],
    ["https://10.0.0.5:5004"],
  ])("refuses %j", (pin) => {
    expect(() => parsePeerPins([pin])).toThrow();
  });

  it("refuses anything but a bounded list", () => {
    expect(() => parsePeerPins({ url: "https://a", fingerprint: BOX })).toThrow();
    expect(() =>
      parsePeerPins(Array.from({ length: 257 }, () => ({ url: "https://a", fingerprint: BOX }))),
    ).toThrow();
  });
});

describe("verifyPeerCertificate", () => {
  const pins = parsePeerPins([
    { url: "https://10.0.0.5:5004", fingerprint: BOX },
    { url: "https://box.tail.ts.net:5004", fingerprint: BOX },
  ]);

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
    const v6 = parsePeerPins([{ url: "https://[fd00::5]:5004", fingerprint: BOX }]);
    expect(verifyPeerCertificate(v6, "[fd00::5]", BOX)).toBe("accept");
    expect(verifyPeerCertificate(v6, "fd00::5", OTHER)).toBe("reject");
  });
});

describe("isPinnedPeerUrl", () => {
  const pins = parsePeerPins([{ url: "https://10.0.0.5:5004", fingerprint: BOX }]);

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
