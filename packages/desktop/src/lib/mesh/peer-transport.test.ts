// @vitest-environment happy-dom
// A socket's events (`CloseEvent`, `ErrorEvent`) are the browser's, which Node 22 lacks.
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWsConnection } from "@/lib/ws-connection";
import { server } from "@/test/msw-server";
import type {
  MeshPeerFetchRequest,
  MeshPeerFetchResponse,
  MeshPeerSocketEvent,
  MeshPeerSocketRequest,
} from "@/shared/mesh-peer-wire";
import { createMachineClient } from "./machine-client";
import {
  BridgedPeerSocket,
  bridgedFetch,
  desktopPeerTransport,
  type PeerTransport,
} from "./peer-transport";

const answer = (status: number, body = ""): MeshPeerFetchResponse => ({
  status,
  statusText: "",
  headers: [["content-type", "application/json"]],
  body: new TextEncoder().encode(body),
});

describe("bridgedFetch", () => {
  it("hands the request to the shell and reads its answer as a Response", async () => {
    const send = vi.fn((_id: string, _request: MeshPeerFetchRequest) =>
      Promise.resolve(answer(200, '{"ok":true}')),
    );
    const response = await bridgedFetch(
      send,
      vi.fn(),
      "box",
    )("https://10.0.0.5:5004/api/x", {
      method: "POST",
      headers: { "X-Cadencr-Token": "device" },
      body: "{}",
    });
    expect(await response.json()).toEqual({ ok: true });
    const request = send.mock.calls[0]?.[1];
    // Main checks the address against that machine's pins before the token goes out.
    expect(request).toMatchObject({
      nodeId: "box",
      url: "https://10.0.0.5:5004/api/x",
      method: "POST",
    });
    const headers = request?.headers.map(([name, value]) => [name.toLowerCase(), value]);
    expect(headers).toContainEqual(["x-cadencr-token", "device"]);
    expect(new TextDecoder().decode(request?.body ?? new Uint8Array())).toBe("{}");
  });

  it("fails as a browser's network failure, with the shell's reason", async () => {
    const send = () => Promise.reject(new Error("presented a certificate that is not the one"));
    const call = bridgedFetch(send, vi.fn(), "box")("https://10.0.0.5:5004/api/x");
    await expect(call).rejects.toThrow(TypeError);
    await expect(call).rejects.toThrow(/Failed to fetch: presented a certificate/);
  });

  it("aborts the shell's request with the caller's signal", async () => {
    const abort = vi.fn();
    const controller = new AbortController();
    // Main has not answered yet (a handshake in progress): the abort settles at once.
    const send = vi.fn(
      (_id: string, _request: MeshPeerFetchRequest) =>
        new Promise<MeshPeerFetchResponse>(() => undefined),
    );
    const call = bridgedFetch(
      send,
      abort,
      "box",
    )("https://10.0.0.5:5004/api/x", {
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    controller.abort();
    await expect(call).rejects.toMatchObject({ name: "AbortError" });
    expect(abort).toHaveBeenCalledWith(send.mock.calls[0]?.[0]);
  });

  it("gives a bodiless status no body", async () => {
    const response = await bridgedFetch(
      () => Promise.resolve(answer(204)),
      vi.fn(),
      "box",
    )("https://10.0.0.5:5004/api/x");
    expect(response.status).toBe(204);
  });
});

describe("BridgedPeerSocket", () => {
  function open() {
    let emit: (event: MeshPeerSocketEvent) => void = () => undefined;
    const handle = { send: vi.fn(), close: vi.fn() };
    const requests: MeshPeerSocketRequest[] = [];
    const socket = new BridgedPeerSocket(
      (request, onEvent) => {
        requests.push(request);
        emit = onEvent;
        return handle;
      },
      { nodeId: "box", url: "wss://10.0.0.5:5004/ws", protocols: ["cadencr-token.device"] },
    );
    return { socket, handle, requests, emit: (event: MeshPeerSocketEvent) => emit(event) };
  }

  it("behaves as a browser WebSocket over the shell's socket", () => {
    const { socket, handle, emit } = open();
    const seen: string[] = [];
    socket.addEventListener("open", () => seen.push("open"));
    socket.addEventListener("message", (event) => seen.push(String((event as MessageEvent).data)));
    socket.addEventListener("close", (event) => seen.push(`close ${(event as CloseEvent).code}`));
    expect(() => socket.send("early")).toThrow();
    emit({ type: "open", protocol: "" });
    socket.send("hello");
    emit({ type: "message", data: "world" });
    socket.close(1000, "client");
    expect(socket.readyState).toBe(2);
    emit({ type: "close", code: 1000, reason: "client", wasClean: true });
    expect(socket.readyState).toBe(3);
    expect(handle.send).toHaveBeenCalledWith("hello");
    expect(handle.close).toHaveBeenCalledWith(1000, "client");
    expect(seen).toEqual(["open", "world", "close 1000"]);
  });

  it("names the machine the socket is for", () => {
    expect(open().requests).toEqual([
      { nodeId: "box", url: "wss://10.0.0.5:5004/ws", protocols: ["cadencr-token.device"] },
    ]);
  });

  it("reports a refused socket as an error, then an abnormal close", () => {
    const { socket, emit } = open();
    const seen: string[] = [];
    socket.addEventListener("error", (event) => seen.push((event as ErrorEvent).message));
    socket.addEventListener("close", (event) => seen.push(`close ${(event as CloseEvent).code}`));
    emit({ type: "error", message: "certificate refused" });
    emit({ type: "close", code: 1006, reason: "", wasClean: false });
    expect(seen).toEqual(["certificate refused", "close 1006"]);
  });
});

describe("createMachineClient with the desktop shell", () => {
  const transport = (): PeerTransport & { calls: string[] } => {
    const calls: string[] = [];
    return {
      calls,
      fetch: (input) => {
        calls.push(input instanceof Request ? input.url : String(input));
        return Promise.resolve(Response.json({ through: "shell" }));
      },
      createSocket: vi.fn(),
    };
  };

  it("sends an https machine's calls and socket through the shell", async () => {
    const shell = transport();
    const client = createMachineClient({
      nodeId: "box",
      baseUrl: "https://10.0.0.5:5004",
      token: "device",
      onAuthRejected: vi.fn(),
      transport: shell,
    });
    expect(await client.get("/api/mesh/nodes")).toEqual({ through: "shell" });
    expect(shell.calls).toEqual(["https://10.0.0.5:5004/api/mesh/nodes"]);
    expect(client.socket().createSocket).toBe(shell.createSocket);
  });

  it("leaves a browser's calls to the browser", () => {
    const client = createMachineClient({
      nodeId: "box",
      baseUrl: "https://10.0.0.5:5004",
      token: "device",
      onAuthRejected: vi.fn(),
      transport: null,
    });
    expect(client.socket().createSocket).toBeUndefined();
  });
});

describe("desktopPeerTransport", () => {
  afterEach(() => {
    delete (window as { cadencr?: unknown }).cadencr;
  });

  it("names its machine on every call it hands the shell, one transport per machine", async () => {
    const meshPeerFetch = vi.fn((_id: string, _request: MeshPeerFetchRequest) =>
      Promise.resolve(answer(200, "{}")),
    );
    const openMeshPeerSocket = vi.fn(() => ({ send: vi.fn(), close: vi.fn() }));
    Object.assign(window, {
      cadencr: { meshPeerFetch, abortMeshPeerFetch: vi.fn(), openMeshPeerSocket },
    });
    const box = desktopPeerTransport("box");
    expect(desktopPeerTransport("box")).toBe(box);
    expect(desktopPeerTransport("mini")).not.toBe(box);
    await box?.fetch("https://10.0.0.5:5004/api/mesh/nodes");
    expect(meshPeerFetch.mock.calls[0]?.[1]).toMatchObject({ nodeId: "box" });
    desktopPeerTransport("mini")?.createSocket("wss://10.0.0.5:5004/ws", ["p"]);
    expect(openMeshPeerSocket).toHaveBeenCalledWith(
      { nodeId: "mini", url: "wss://10.0.0.5:5004/ws", protocols: ["p"] },
      expect.any(Function),
    );
  });
});

describe("createMachineClient in a browser (no desktop shell)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("calls the machine directly with the browser's fetch and WebSocket", async () => {
    expect(desktopPeerTransport("box")).toBeNull();
    const cors = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
    };
    server.use(
      http.options(
        "https://10.0.0.5:5004/api/mesh/nodes",
        () => new HttpResponse(null, { status: 204, headers: cors }),
      ),
      http.get("https://10.0.0.5:5004/api/mesh/nodes", ({ request }) =>
        HttpResponse.json({ direct: request.headers.get("x-cadencr-token") }, { headers: cors }),
      ),
    );
    const client = createMachineClient({
      nodeId: "box",
      baseUrl: "https://10.0.0.5:5004",
      token: "device",
      onAuthRejected: vi.fn(),
    });
    expect(await client.get("/api/mesh/nodes")).toEqual({ direct: "device" });

    const opened: Array<{ url: string; protocols: unknown }> = [];
    class BrowserSocket extends EventTarget {
      readyState = 0;
      constructor(url: string, protocols?: string[]) {
        super();
        opened.push({ url, protocols });
      }
      send = vi.fn();
      close = vi.fn();
    }
    vi.stubGlobal("WebSocket", BrowserSocket);
    const target = client.socket();
    expect(target.createSocket).toBeUndefined();
    createWsConnection({ ...target, onMessage: vi.fn() });
    expect(opened).toEqual([
      { url: "wss://10.0.0.5:5004/ws", protocols: ["cadencr-token.device"] },
    ]);
  });
});
