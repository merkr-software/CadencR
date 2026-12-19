import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import tls from "node:tls";
import { ensureCertificates, startProxy } from "./bench/lib/proxy.mjs";

async function proxyFor(t, options) {
  const dir = mkdtempSync(join(tmpdir(), "bench-proxy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const certs = options.mode === "capture" ? ensureCertificates(dir) : undefined;
  const proxy = await startProxy({ dir, certs, ...options });
  t.after(proxy.stop);
  return { ...proxy, certs };
}

function request(port, method, path, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, method, path, headers, agent: false });
    req.on("error", reject);
    req.on("connect", (res, socket) => {
      socket.destroy();
      resolve(res.statusCode);
    });
    req.on("response", (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.end();
  });
}

test("capture accepts only the configured TLS authority", async (t) => {
  const proxy = await proxyFor(t, { mode: "capture" });
  for (const path of ["/", "http://example.org/", "http://127.0.0.1/"]) {
    assert.equal(await request(proxy.port, "GET", path), 403);
  }
  for (const target of [
    "127.0.0.1:8080",
    "api.anthropic.com:80",
    "api.anthropic.com.example:443",
  ]) {
    assert.equal(await request(proxy.port, "CONNECT", target), 403);
  }
  const req = http.request({
    hostname: "127.0.0.1",
    port: proxy.port,
    method: "CONNECT",
    path: "api.anthropic.com:443",
    agent: false,
  });
  const connected = once(req, "connect");
  req.end();
  const [response, socket] = await connected;
  t.after(() => socket.destroy());
  assert.equal(response.statusCode, 200);
  const secure = tls.connect({
    socket,
    servername: "api.anthropic.com",
    ca: readFileSync(proxy.certs.ca),
  });
  await once(secure, "secureConnect");
  assert.equal(secure.authorized, true);
  secure.destroy();
  assert.equal(proxy.rows.length, 0);
});

test("replay accepts only origin-form requests and forwards to the configured replay server", async (t) => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push([req.url, req.headers["proxy-authorization"]]);
    res.writeHead(204).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const proxy = await proxyFor(t, {
    mode: "replay",
    upstream: `http://127.0.0.1:${server.address().port}`,
  });
  assert.equal(await request(proxy.port, "GET", "http://example.org/"), 400);
  assert.equal(await request(proxy.port, "GET", "//example.org/"), 400);
  assert.equal(await request(proxy.port, "CONNECT", "api.anthropic.com:443"), 403);
  const headers = { "proxy-authorization": "test-only" };
  assert.equal(await request(proxy.port, "POST", "/v1/messages?beta=true", headers), 204);
  assert.deepEqual(seen, [["/v1/messages?beta=true", undefined]]);
  assert.equal(proxy.rows.length, 1);
});
