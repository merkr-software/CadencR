// Logging proxy for every model request of the measured app.
//
// - `replay` (Track A): the app's ANTHROPIC_BASE_URL points here; requests go
//   to ADEMark's replay server and their arrival time is logged.
// - `capture` (Track B): the app's HTTPS_PROXY points here. CONNECTs to
//   api.anthropic.com are terminated with a bench-local CA that only the agent
//   CLI trusts (NODE_EXTRA_CA_CERTS), forwarded to the real API and logged
//   (auth headers never logged). Other destinations are refused.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import tls from "node:tls";
import zlib from "node:zlib";
import { nowMs } from "./cdp.mjs";

const CAPTURE_URL = new URL("https://api.anthropic.com");
const CAPTURE_AUTHORITY = CAPTURE_URL.hostname + ":443";
const SECRET_HEADERS = /^(authorization|x-api-key|cookie|proxy-authorization)$/i;

function openssl(args, cwd) {
  const result = spawnSync("openssl", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`openssl ${args[0]}: ${result.stderr.trim()}`);
}

/** A bench-local CA and a leaf for api.anthropic.com, made once per bench root. */
export function ensureCertificates(root) {
  const dir = path.join(root, "ca");
  const files = {
    ca: path.join(dir, "ca.pem"),
    key: path.join(dir, "leaf.key"),
    cert: path.join(dir, "leaf.pem"),
  };
  if (Object.values(files).every(existsSync)) return files;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(
    path.join(dir, "ca.cnf"),
    "[req]\ndistinguished_name=dn\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n" +
      "[leaf]\nsubjectAltName=DNS:api.anthropic.com\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n",
  );
  openssl(
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      "ca.key",
      "-out",
      "ca.pem",
      "-days",
      "60",
      "-subj",
      "/CN=Cadencr Bench Local CA",
      "-config",
      "ca.cnf",
      "-extensions",
      "ca",
    ],
    dir,
  );
  openssl(
    [
      "req",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      "leaf.key",
      "-out",
      "leaf.csr",
      "-subj",
      "/CN=api.anthropic.com",
      "-config",
      "ca.cnf",
    ],
    dir,
  );
  openssl(
    [
      "x509",
      "-req",
      "-in",
      "leaf.csr",
      "-CA",
      "ca.pem",
      "-CAkey",
      "ca.key",
      "-CAcreateserial",
      "-out",
      "leaf.pem",
      "-days",
      "60",
      "-extfile",
      "ca.cnf",
      "-extensions",
      "leaf",
    ],
    dir,
  );
  return files;
}

/** Usage of a Messages answer, from its SSE events or its JSON body. */
export function usageOf(contentType, text) {
  const merge = (into, usage) => {
    for (const [key, value] of Object.entries(usage ?? {}))
      if (typeof value === "number") into[key] = value;
  };
  const usage = {};
  let model = null;
  let stopReason = null;
  if (contentType.includes("text/event-stream")) {
    for (const line of text.split("\n")) {
      if (!line.startsWith("data: ")) continue;
      let event;
      try {
        event = JSON.parse(line.slice(6));
      } catch {
        continue;
      }
      if (event.type === "message_start") {
        merge(usage, event.message?.usage);
        model = event.message?.model ?? model;
      }
      if (event.type === "message_delta") {
        merge(usage, event.usage);
        stopReason = event.delta?.stop_reason ?? stopReason;
      }
    }
  } else {
    try {
      const body = JSON.parse(text);
      merge(usage, body.usage);
      model = body.model ?? null;
      stopReason = body.stop_reason ?? null;
    } catch {
      return { usage: null, model, stopReason };
    }
  }
  return { usage: Object.keys(usage).length ? usage : null, model, stopReason };
}

function cleanHeaders(headers) {
  return Object.fromEntries(Object.entries(headers).filter(([key]) => !SECRET_HEADERS.test(key)));
}

/** The answer as text, decompressed for the log only (the client gets the raw bytes). */
function decodeBody(buffer, encoding) {
  try {
    if (encoding === "gzip") return zlib.gunzipSync(buffer).toString("utf8");
    if (encoding === "br") return zlib.brotliDecompressSync(buffer).toString("utf8");
    if (encoding === "deflate") return zlib.inflateSync(buffer).toString("utf8");
  } catch (error) {
    return `undecodable ${encoding} body: ${error.message}`;
  }
  return buffer.toString("utf8");
}

/** Logs one request/response pair; the request body goes to its own file. */
function makeRecorder(dir) {
  mkdirSync(path.join(dir, "bodies"), { recursive: true });
  let count = 0;
  const rows = [];
  const record = ({
    tRequest,
    tFirstByte,
    tEnd,
    host,
    req,
    reqBody,
    status,
    resHeaders,
    resText,
  }) => {
    count += 1;
    const bodyFile = path.join("bodies", `${String(count).padStart(5, "0")}.json`);
    writeFileSync(path.join(dir, bodyFile), reqBody);
    let request = null;
    try {
      request = JSON.parse(reqBody.toString("utf8") || "null");
    } catch {
      request = null;
    }
    const parsed = usageOf(String(resHeaders["content-type"] ?? ""), resText);
    const row = {
      n: count,
      t_request: tRequest,
      t_first_byte: tFirstByte,
      t_end: tEnd,
      host,
      method: req.method,
      path: req.url,
      status,
      request_model: request?.model ?? null,
      model: parsed.model,
      stream: request?.stream === true,
      usage: parsed.usage,
      stop_reason: parsed.stopReason,
      user_agent: req.headers["user-agent"] ?? null,
      headers: cleanHeaders(req.headers),
      request_id: resHeaders["request-id"] ?? null,
      body: bodyFile,
    };
    rows.push(row);
    appendFileSync(path.join(dir, "requests.jsonl"), `${JSON.stringify(row)}\n`);
  };
  return { rows, record };
}

/** Forwards `req` to `target` (http or https), streams the answer back, logs both. */
function forward({ req, res, target, host, recorder }) {
  if (!req.url.startsWith("/") || req.url.startsWith("//")) {
    res.writeHead(400).end();
    return;
  }
  const tRequest = nowMs();
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const reqBody = Buffer.concat(chunks);
    const client = target.protocol === "https:" ? https : http;
    const headers = { ...req.headers, host: target.host };
    delete headers["proxy-connection"];
    delete headers["proxy-authorization"];
    const upstream = client.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port,
        method: req.method,
        path: req.url,
        headers,
      },
      (answer) => {
        const tFirstByte = nowMs();
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        const parts = [];
        answer.on("data", (chunk) => {
          parts.push(chunk);
          res.write(chunk);
        });
        answer.on("end", () => {
          res.end();
          recorder.record({
            tRequest,
            tFirstByte,
            tEnd: nowMs(),
            host,
            req,
            reqBody,
            status: answer.statusCode,
            resHeaders: answer.headers,
            resText: decodeBody(Buffer.concat(parts), answer.headers["content-encoding"]),
          });
        });
      },
    );
    upstream.on("error", (error) => {
      recorder.record({
        tRequest,
        tFirstByte: null,
        tEnd: nowMs(),
        host,
        req,
        reqBody,
        status: 599,
        resHeaders: {},
        resText: String(error),
      });
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    upstream.end(reqBody);
  });
}

/** Starts the proxy; `mode` is "replay" (with `upstream`) or "capture" (with `certs`). */
export async function startProxy({ dir, mode, upstream, certs }) {
  const recorder = makeRecorder(dir);
  const replay = mode === "replay" ? new URL(upstream) : null;
  const secureContext =
    mode === "capture"
      ? tls.createSecureContext({
          key: readFileSync(certs.key),
          cert: readFileSync(certs.cert),
        })
      : null;
  const inner = http.createServer((req, res) =>
    forward({
      req,
      res,
      target: CAPTURE_URL,
      host: CAPTURE_URL.hostname,
      recorder,
    }),
  );
  const server = http.createServer((req, res) => {
    if (replay) {
      forward({ req, res, target: replay, host: "replay", recorder });
      return;
    }
    // Capture only ever needs a CONNECT to the configured model API.
    res.writeHead(403).end();
  });
  // Every socket, so stop() can end them: a raw socket wrapped by TLSSocket
  // never emits its own "close", and server.close() would wait for it forever.
  const sockets = new Set();
  const track = (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  };
  server.on("connection", track);
  server.on("connect", (req, socket, head) => {
    // Node detaches its HTTP handlers on CONNECT. Close our half even
    // when the client never sends a FIN or disconnects during the reply.
    socket.once("error", () => socket.destroy());
    if (!secureContext || req.url.toLowerCase() !== CAPTURE_AUTHORITY) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n", () => socket.destroy());
      return;
    }
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    const secure = new tls.TLSSocket(socket, {
      isServer: true,
      secureContext,
      ALPNProtocols: ["http/1.1"],
    });
    track(secure);
    secure.once("close", () => socket.destroy());
    if (head.length) secure.unshift(head);
    inner.emit("connection", secure);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: server.address().port,
    rows: recorder.rows,
    stop: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      }),
  };
}
