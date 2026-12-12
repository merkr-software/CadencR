import { describe, expect, it, vi } from "vitest";
vi.mock("./renderer-window-security", () => ({ rendererLoadTarget: vi.fn() }));
import { PeerRedirectGuard, serviceRequestHeaders } from "./service-transport";

const config = { baseUrl: "http://127.0.0.1:5106", authToken: "main-process-secret" };
const target = { kind: "url", value: "http://127.0.0.1:1427/" } as const;
const frame = { processId: 2, routingId: 3, url: target.value };
const renderer = { id: 1, mainFrame: frame };
const request = {
  url: `${config.baseUrl}/api/projects`,
  webContentsId: 1,
  frame,
  resourceType: "xhr",
  requestHeaders: { "Content-Type": "application/octet-stream" },
};

describe("main-process sidecar credential broker", () => {
  it.each(["xhr", "image", "media", "other"])(
    "preserves headers and native %s transport",
    (resourceType) => {
      const headers = serviceRequestHeaders({ ...request, resourceType }, renderer, target, config);
      expect(headers).toEqual({
        "Content-Type": "application/octet-stream",
        "X-Cadencr-Token": config.authToken,
      });
      expect(request.requestHeaders).not.toHaveProperty("X-Cadencr-Token");
    },
  );

  it.each([
    "/ws",
    "/api/terminal/ws",
    "/api/neovim/ws",
    "/api/lsp/sessions/test/ws",
    "/api/plugin-tabs/ws",
  ])("authenticates websocket %s without a secret protocol", (path) => {
    const headers = serviceRequestHeaders(
      { ...request, resourceType: "webSocket", url: `ws://127.0.0.1:5106${path}` },
      renderer,
      target,
      config,
    );
    expect(headers["X-Cadencr-Token"]).toBe(config.authToken);
    expect(headers).not.toHaveProperty("Sec-WebSocket-Protocol");
  });

  it("strips bearer credentials on redirects and refuses alternate targets", () => {
    for (const url of [
      "https://evil.example/api/projects",
      "http://localhost:5106/api/projects",
      "http://127.0.0.1:5107/api/projects",
      `${config.baseUrl}/not-api`,
      "http://user@127.0.0.1:5106/api/projects",
    ]) {
      const headers = serviceRequestHeaders(
        { ...request, url, requestHeaders: { "x-Cadencr-token": config.authToken } },
        renderer,
        target,
        config,
      );
      expect(Object.values(headers), url).not.toContain(config.authToken);
    }
  });

  it("refuses guests, subframes, missing frames and navigated renderers", () => {
    for (const change of [
      { webContentsId: 2 },
      { frame: null },
      { frame: undefined },
      { frame: { ...frame, routingId: 4 } },
      { frame: { ...frame, processId: 5 } },
      { frame: { ...frame, url: "http://127.0.0.1:9999/" } },
      { resourceType: "mainFrame" },
      { resourceType: "subFrame" },
    ])
      expect(
        serviceRequestHeaders({ ...request, ...change }, renderer, target, config),
      ).not.toHaveProperty("X-Cadencr-Token");
    expect(serviceRequestHeaders(request, null, target, config)).not.toHaveProperty(
      "X-Cadencr-Token",
    );
    expect(
      serviceRequestHeaders(
        request,
        { ...renderer, mainFrame: { ...frame, url: "https://evil.example" } },
        target,
        config,
      ),
    ).not.toHaveProperty("X-Cadencr-Token");
  });

  it("preserves scoped plugin authentication without adding a conflicting launch bearer", () => {
    const headers = serviceRequestHeaders(
      { ...request, requestHeaders: { "X-Cadencr-Plugin-Token": "grant" } },
      renderer,
      target,
      config,
    );
    expect(headers).toEqual({ "X-Cadencr-Plugin-Token": "grant" });
  });

  describe("device tokens for other machines of the mesh", () => {
    const peer = "https://10.0.0.5:5004";
    const isPeerUrl = (url: string) => url.startsWith(`${peer}/`);
    const peerRequest = {
      ...request,
      url: `${peer}/api/features/active`,
      requestHeaders: { "X-Cadencr-Token": "device-token-for-box" },
    };

    it("lets the renderer's device token through to a pinned machine", () => {
      const headers = serviceRequestHeaders(peerRequest, renderer, target, config, isPeerUrl);
      expect(headers).toEqual({ "X-Cadencr-Token": "device-token-for-box" });
    });

    it("never forwards it to an origin that is not pinned", () => {
      const headers = serviceRequestHeaders(
        { ...peerRequest, url: "https://evil.example/api/features/active" },
        renderer,
        target,
        config,
        isPeerUrl,
      );
      expect(headers).not.toHaveProperty("X-Cadencr-Token");
    });

    it("never lets the launch credential out, even to a pinned machine", () => {
      const headers = serviceRequestHeaders(
        { ...peerRequest, requestHeaders: { "X-Cadencr-Token": config.authToken } },
        renderer,
        target,
        config,
        isPeerUrl,
      );
      expect(Object.values(headers)).not.toContain(config.authToken);
    });

    it("strips renderer tokens when no machine is pinned", () => {
      expect(serviceRequestHeaders(peerRequest, renderer, target, config)).not.toHaveProperty(
        "X-Cadencr-Token",
      );
    });

    it("drops the renderer's Origin from a socket to a pinned machine only", () => {
      const socket = {
        ...peerRequest,
        url: "wss://10.0.0.5:5004/ws",
        resourceType: "webSocket",
        requestHeaders: { Origin: "null" },
      };
      const peerWs = (url: string) => url.startsWith("wss://10.0.0.5:5004/");
      expect(serviceRequestHeaders(socket, renderer, target, config, peerWs)).not.toHaveProperty(
        "Origin",
      );
      // A pinned machine's HTTP answers keep CORS, and other sockets their Origin.
      expect(
        serviceRequestHeaders({ ...socket, resourceType: "xhr" }, renderer, target, config, peerWs),
      ).toHaveProperty("Origin", "null");
      expect(
        serviceRequestHeaders(
          { ...socket, url: "wss://evil.example/ws" },
          renderer,
          target,
          config,
          peerWs,
        ),
      ).toHaveProperty("Origin", "null");
    });
  });
});

describe("PeerRedirectGuard", () => {
  const isPeer = (url: string): boolean =>
    url.startsWith("https://10.0.0.5:5004") || url.startsWith("https://10.0.0.6:5004");

  it("refuses, once, the next hop of a machine's redirect to another origin", () => {
    const guard = new PeerRedirectGuard();
    guard.noteRedirect(7, "https://10.0.0.5:5004/api/projects", "https://10.0.0.6:5004/x", isPeer);
    guard.noteRedirect(8, "https://10.0.0.5:5004/api/a", "http://127.0.0.1:5005/api/b", isPeer);
    expect(guard.takeRefusal(7)).toBe(true);
    expect(guard.takeRefusal(7)).toBe(false);
    expect(guard.takeRefusal(8)).toBe(true);
  });

  it("lets a same-origin redirect and any redirect not from a machine through", () => {
    const guard = new PeerRedirectGuard();
    guard.noteRedirect(1, "https://10.0.0.5:5004/api/a", "https://10.0.0.5:5004/api/a/", isPeer);
    guard.noteRedirect(2, "https://example.com/a", "https://10.0.0.6:5004/a", isPeer);
    expect(guard.takeRefusal(1)).toBe(false);
    expect(guard.takeRefusal(2)).toBe(false);
  });
});
