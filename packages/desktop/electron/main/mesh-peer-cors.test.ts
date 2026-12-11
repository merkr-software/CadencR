import { describe, expect, it } from "vitest";
import { blocksUnpinnedConnection, rendererOrigin, withPeerCors } from "./mesh-peer-cors";

describe("mesh peer CORS", () => {
  it("reads the renderer origin as Chromium sends it", () => {
    expect(rendererOrigin({ kind: "url", value: "http://127.0.0.1:1420/index.html" })).toBe(
      "http://127.0.0.1:1420",
    );
    expect(rendererOrigin({ kind: "file", value: "/app/out/renderer/index.html" })).toBe("null");
  });

  it("grants the renderer read access to a pinned machine's answers, without credentials", () => {
    const headers = withPeerCors(
      {
        "content-type": ["application/json"],
        "access-control-allow-origin": ["https://other:5004"],
        "Access-Control-Allow-Credentials": ["true"],
      },
      "null",
      true,
    );
    expect(headers).toEqual({
      "content-type": ["application/json"],
      "Access-Control-Allow-Origin": ["null"],
      "Access-Control-Allow-Headers": ["x-cadencr-token, content-type"],
      "Access-Control-Allow-Methods": ["GET, POST, PUT, DELETE, PATCH"],
    });
  });

  it("leaves every other answer untouched", () => {
    const headers = { "access-control-allow-origin": ["https://site.example"] };
    expect(withPeerCors(headers, "null", false)).toBe(headers);
  });

  it("lets the app window open TLS connections only to a pinned machine", () => {
    const isPeer = (url: string) =>
      url.startsWith("https://10.0.0.5:5004/") || url.startsWith("wss://10.0.0.5:5004/");
    expect(blocksUnpinnedConnection("https://10.0.0.5:5004/api/projects", "xhr", isPeer)).toBe(
      false,
    );
    expect(blocksUnpinnedConnection("wss://10.0.0.5:5004/ws", "webSocket", isPeer)).toBe(false);
    expect(blocksUnpinnedConnection("https://evil.example/collect", "xhr", isPeer)).toBe(true);
    expect(blocksUnpinnedConnection("wss://evil.example/ws", "webSocket", isPeer)).toBe(true);
    expect(blocksUnpinnedConnection("https://evil.example/beacon", "ping", isPeer)).toBe(true);
    // This machine's service, and what the CSP already governs (images, frames), pass through.
    expect(blocksUnpinnedConnection("http://127.0.0.1:5004/api/projects", "xhr", isPeer)).toBe(
      false,
    );
    expect(blocksUnpinnedConnection("https://evil.example/a.png", "image", isPeer)).toBe(false);
  });
});
