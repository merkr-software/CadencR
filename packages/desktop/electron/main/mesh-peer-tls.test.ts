import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import type { MeshPeerSocketEvent } from "../../src/shared/mesh-peer-wire";
import { server as mswServer } from "../../src/test/msw-server";
import { sendPeerRequest } from "./mesh-peer-http";
import { onPeerTrustRetired, parsePeerPin, replacePeerPins, type PeerPin } from "./mesh-peer-pins";
import { relayPeerSocket, type PeerSocketPort } from "./mesh-peer-socket";
import { connectPeer, PeerConnections, PeerCertificateError } from "./mesh-peer-tls";

interface Identity {
  key: string;
  cert: string;
  fingerprint: string;
}

/** A machine's self-signed certificate, as the service makes one. */
function selfSigned(dir: string, name: string): Identity {
  const key = path.join(dir, `${name}.key`);
  const cert = path.join(dir, `${name}.crt`);
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "2",
      "-subj",
      `/CN=${name}`,
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const pem = readFileSync(cert, "utf8");
  return {
    key: readFileSync(key, "utf8"),
    cert: pem,
    fingerprint: new X509Certificate(pem).fingerprint256,
  };
}

interface Machine {
  origin: string;
  requests: Array<Record<string, string | string[] | undefined>>;
  socketProtocols: Array<string | undefined>;
  connections: Set<Socket>;
  close(): Promise<void>;
}

/** A machine on 127.0.0.1 serving `identity`: `/who` names it, `/moved` redirects, `/ws` echoes. */
async function machine(name: string, identity: Identity): Promise<Machine> {
  const requests: Machine["requests"] = [];
  const socketProtocols: Machine["socketProtocols"] = [];
  const connections = new Set<Socket>();
  const server = https.createServer({ key: identity.key, cert: identity.cert }, (req, res) => {
    requests.push(req.headers);
    if (req.url === "/moved") {
      res.writeHead(302, { location: "https://elsewhere.example/" }).end();
      return;
    }
    if (req.url === "/empty-gzip") {
      res.writeHead(200, { "content-encoding": "gzip" }).end();
      return;
    }
    if (req.url === "/zstd") {
      res.writeHead(200, { "content-encoding": "zstd" }).end("not decodable here");
      return;
    }
    if (req.url === "/gzip") {
      res
        .writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" })
        .end(gzipSync(JSON.stringify({ name, compressed: true })));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ name }));
  });
  server.on("connection", (socket: Socket) => {
    connections.add(socket);
    socket.on("close", () => connections.delete(socket));
  });
  const sockets = new WebSocketServer({ server, path: "/ws" });
  sockets.on("connection", (socket, upgrade) => {
    socketProtocols.push(upgrade.headers["sec-websocket-protocol"]);
    socket.on("message", (data) => socket.send(`${name}:${data}`));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `https://127.0.0.1:${port}`,
    requests,
    socketProtocols,
    connections,
    close: async () => {
      for (const client of sockets.clients) client.terminate();
      sockets.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** The renderer's end of a relayed socket. */
function fakePort() {
  const events: MeshPeerSocketEvent[] = [];
  const bus = new EventEmitter();
  const port: PeerSocketPort = {
    postMessage: (event) => {
      events.push(event);
      bus.emit("event", event);
    },
    on: (event: "message" | "close", listener: (message: { data: unknown }) => void) =>
      bus.on(event === "message" ? "command" : "port-close", listener),
    start: () => undefined,
    close: () => undefined,
  };
  const next = (type: MeshPeerSocketEvent["type"]): Promise<MeshPeerSocketEvent> =>
    new Promise((resolve) => {
      const seen = events.find((event) => event.type === type);
      if (seen) resolve(seen);
      const listener = (event: MeshPeerSocketEvent) => {
        if (event.type !== type) return;
        bus.off("event", listener);
        resolve(event);
      };
      bus.on("event", listener);
    });
  return { port, events, next, send: (data: unknown) => bus.emit("command", { data }) };
}

/** A call for machine `nodeId`, as the renderer hands main one. */
const get = (
  nodeId: string,
  url: string,
  connections: PeerConnections,
  headers: Array<[string, string]> = [],
) =>
  sendPeerRequest(
    { nodeId, url, method: "GET", headers, body: null },
    { connections, launchToken: "launch" },
  );

/** Machine `nodeId` at `origin`, with `identity`'s certificate; a relay's word when `relayed`. */
const pinOf = (nodeId: string, origin: string, identity: Identity, relayed = false): PeerPin =>
  parsePeerPin(origin, identity.fingerprint, { nodeId, publicPki: !relayed });

const text = (body: Uint8Array) => Buffer.from(body).toString("utf8");

/** A relayed socket to machine `nodeId` at `origin`'s `/ws`, as the renderer asks main for one. */
const relay = (
  renderer: ReturnType<typeof fakePort>,
  nodeId: string,
  origin: string,
  connections: PeerConnections,
  protocols: string[] = [],
) =>
  relayPeerSocket(
    renderer.port,
    { nodeId, url: `${origin.replace("https", "wss")}/ws`, protocols },
    { connections, launchToken: "launch" },
  );

let dir = "";
let identityA: Identity;
let identityB: Identity;
const started: Machine[] = [];

beforeAll(() => {
  // These are real TLS handshakes: MSW's socket interception would answer them itself.
  mswServer.close();
  dir = mkdtempSync(path.join(tmpdir(), "mesh-peer-tls-"));
  identityA = selfSigned(dir, "machine-a");
  identityB = selfSigned(dir, "machine-b");
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  mswServer.listen({ onUnhandledFrame: "bypass" });
});

afterEach(async () => {
  replacePeerPins([]);
  await Promise.all(started.splice(0).map((started) => started.close()));
});

/** Two machines on one host, different ports, each pinned with its own certificate. */
async function twoMachinesOnOneHost(): Promise<{ a: Machine; b: Machine; pins: PeerPin[] }> {
  const a = await machine("a", identityA);
  const b = await machine("b", identityB);
  started.push(a, b);
  const pins = [pinOf("a", a.origin, identityA), pinOf("b", b.origin, identityB)];
  replacePeerPins(pins);
  return { a, b, pins };
}

describe("pinned calls to machines sharing a host", () => {
  it("reaches each machine with its own certificate", async () => {
    const { a, b } = await twoMachinesOnOneHost();
    const connections = new PeerConnections();
    expect(text((await get("a", `${a.origin}/who`, connections)).body)).toBe('{"name":"a"}');
    expect(text((await get("b", `${b.origin}/who`, connections)).body)).toBe('{"name":"b"}');
  });

  it("refuses a port presenting the other machine's certificate, before sending anything", async () => {
    const { b } = await twoMachinesOnOneHost();
    // A's origin now answers with B's certificate (same host, so a host-wide pin would pass).
    const impostor = await machine("impostor", identityB);
    started.push(impostor);
    replacePeerPins([pinOf("a", impostor.origin, identityA), pinOf("b", b.origin, identityB)]);
    const connections = new PeerConnections();
    const call = get("a", `${impostor.origin}/who`, connections, [["X-Cadencr-Token", "device"]]);
    await expect(call).rejects.toBeInstanceOf(PeerCertificateError);
    expect(impostor.requests).toEqual([]);
    expect(text((await get("b", `${b.origin}/who`, connections)).body)).toBe('{"name":"b"}');
  });

  it("never sends a machine's token to another machine a relay listed at its address", async () => {
    const { a, pins } = await twoMachinesOnOneHost();
    // A relay says "b" answers at A's origin: a call for b must not reach A.
    replacePeerPins([...pins, pinOf("b", a.origin, identityB, true)]);
    const connections = new PeerConnections();
    const call = get("b", `${a.origin}/api/mesh/nodes`, connections, [["X-Cadencr-Token", "b"]]);
    await expect(call).rejects.toBeInstanceOf(PeerCertificateError);
    expect(a.requests).toEqual([]);
    // A, called for itself there, still answers.
    expect(text((await get("a", `${a.origin}/who`, connections)).body)).toBe('{"name":"a"}');
    await expect(get("c", `${a.origin}/who`, connections)).rejects.toThrow(/paired machine/);
  });

  it("refuses an origin that is not pinned, and follows no redirect", async () => {
    const { a } = await twoMachinesOnOneHost();
    const connections = new PeerConnections();
    await expect(get("a", "https://127.0.0.1:1/who", connections)).rejects.toThrow(
      /paired machine/,
    );
    const moved = await get("a", `${a.origin}/moved`, connections);
    expect(moved.status).toBe(302);
    expect(a.requests).toHaveLength(1);
  });

  it("sends the device token, never the launch credential nor the page's Origin", async () => {
    const { a } = await twoMachinesOnOneHost();
    const connections = new PeerConnections();
    await get("a", `${a.origin}/who`, connections, [
      ["X-Cadencr-Token", "device"],
      ["Origin", "null"],
    ]);
    await get("a", `${a.origin}/who`, connections, [["X-Cadencr-Token", "launch"]]);
    expect(a.requests[0]).toMatchObject({ "x-cadencr-token": "device" });
    expect(a.requests[0]).not.toHaveProperty("origin");
    expect(a.requests[1]).not.toHaveProperty("x-cadencr-token");
  });
});

describe("pinned calls: transport details", () => {
  it("decodes a compressed answer", async () => {
    const { a } = await twoMachinesOnOneHost();
    const answer = await get("a", `${a.origin}/gzip`, new PeerConnections());
    expect(text(answer.body)).toBe('{"name":"a","compressed":true}');
    expect(answer.headers.map(([name]) => name.toLowerCase())).not.toContain("content-encoding");
    expect(a.requests[0]?.["accept-encoding"]).toContain("gzip");
  });

  it("reads an empty or bodiless compressed answer as empty, and refuses an unasked encoding", async () => {
    const { a } = await twoMachinesOnOneHost();
    const connections = new PeerConnections();
    expect((await get("a", `${a.origin}/empty-gzip`, connections)).body).toHaveLength(0);
    const head = await sendPeerRequest(
      { nodeId: "a", url: `${a.origin}/gzip`, method: "HEAD", headers: [], body: null },
      { connections, launchToken: "launch" },
    );
    expect(head.status).toBe(200);
    await expect(get("a", `${a.origin}/zstd`, connections)).rejects.toThrow(/not asked for: zstd/);
  });

  it("leaves no connect timeout on a socket once its certificate passed", async () => {
    const { a } = await twoMachinesOnOneHost();
    const socket = await connectPeer({ nodeId: "a", origin: a.origin });
    // Later idle timeouts (pool, request, socket handshake) must not read as a connect failure.
    expect(socket.listenerCount("timeout")).toBe(0);
    socket.destroy();
  });

  it("settles an abort at once, while the handshake still waits", async () => {
    // Accepts TCP and never speaks TLS: the handshake would run to its timeout.
    const held: Socket[] = [];
    const silent = createServer((socket) => held.push(socket));
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    const origin = `https://127.0.0.1:${(silent.address() as AddressInfo).port}`;
    replacePeerPins([pinOf("a", origin, identityA)]);
    const controller = new AbortController();
    const started = Date.now();
    const call = sendPeerRequest(
      { nodeId: "a", url: `${origin}/who`, method: "GET", headers: [], body: null },
      { connections: new PeerConnections(), launchToken: "launch", signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 50);
    await expect(call).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - started).toBeLessThan(2_000);
    for (const socket of held) socket.destroy();
    silent.close();
  });
});

describe("relayed sockets to machines sharing a host", () => {
  it("passes the device token's subprotocol, never the launch credential's", async () => {
    const { a } = await twoMachinesOnOneHost();
    const renderer = fakePort();
    relay(renderer, "a", a.origin, new PeerConnections(), [
      "cadencr-token.device",
      "cadencr-token.launch",
    ]);
    await renderer.next("open");
    expect(a.socketProtocols).toEqual(["cadencr-token.device"]);
  });

  it("opens a socket to the machine with its own certificate", async () => {
    const { a } = await twoMachinesOnOneHost();
    const renderer = fakePort();
    relay(renderer, "a", a.origin, new PeerConnections());
    await renderer.next("open");
    renderer.send({ type: "send", data: "ping" });
    expect(await renderer.next("message")).toEqual({ type: "message", data: "a:ping" });
  });

  it("never opens one to a port presenting another machine's certificate", async () => {
    await twoMachinesOnOneHost();
    const impostor = await machine("impostor", identityB);
    started.push(impostor);
    replacePeerPins([pinOf("a", impostor.origin, identityA)]);
    const renderer = fakePort();
    relay(renderer, "a", impostor.origin, new PeerConnections());
    expect(await renderer.next("close")).toMatchObject({ code: 1006, wasClean: false });
    expect(renderer.events.some((event) => event.type === "open")).toBe(false);
    expect(impostor.requests).toEqual([]);
  });
});

describe("retiring trust", () => {
  it("closes the pooled connections and sockets of a retired origin only", async () => {
    const { a, b, pins } = await twoMachinesOnOneHost();
    const connections = new PeerConnections();
    const stop = onPeerTrustRetired((peers) => connections.retire(peers));
    await get("a", `${a.origin}/who`, connections);
    await get("b", `${b.origin}/who`, connections);
    const socketA = fakePort();
    const socketB = fakePort();
    relay(socketA, "a", a.origin, connections);
    relay(socketB, "b", b.origin, connections);
    await Promise.all([socketA.next("open"), socketB.next("open")]);
    // Each machine holds this client's connections (pooled, or taken over by its socket).
    expect(a.connections.size).toBeGreaterThan(0);
    const bConnections = b.connections.size;
    expect(bConnections).toBeGreaterThan(0);

    // A's certificate changes (or A is unpaired): only A's connections go.
    replacePeerPins([pins[1] as PeerPin]);
    expect(await socketA.next("close")).toMatchObject({ code: 1006 });
    await expect.poll(() => a.connections.size).toBe(0);
    expect(b.connections.size).toBe(bConnections);
    expect(socketB.events.some((event) => event.type === "close")).toBe(false);
    await expect(get("a", `${a.origin}/who`, connections)).rejects.toThrow(/paired machine/);
    expect(text((await get("b", `${b.origin}/who`, connections)).body)).toBe('{"name":"b"}');
    stop();
  });
});
