import { BROWSER_ERROR, publicBridgeError } from "./browser-bridge-errors";
import crypto from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { optionalNumber, requiredRecord, requiredString } from "./browser-arg-validation";
import { authenticateBridgeCaller } from "./browser-bridge-auth";
import type { BrowserBridgeResult } from "./browser-mcp-dispatch";

export interface BrowserBridgeRequestPayload {
  tool_name: string;
  args: Record<string, unknown>;
  // Feature the calling MCP subprocess is pinned to; used as the browser scope so
  // agent-opened tabs show up in that feature's Browser panel. A feature-scoped
  // caller must name its own feature; only the service may omit it (scopeless).
  feature_id?: number;
}

export interface BrowserBridgeHandle {
  url: string;
  token: string;
  stop: () => Promise<void>;
}

export interface BrowserBridgeServerOptions {
  token?: string;
  dispatch: (
    toolName: string,
    args: Record<string, unknown>,
    featureId?: number,
    signal?: AbortSignal,
  ) => Promise<BrowserBridgeResult>;
}

export async function startBrowserBridgeServer(
  options: BrowserBridgeServerOptions,
): Promise<BrowserBridgeHandle> {
  const token = options.token ?? crypto.randomBytes(32).toString("base64url");
  const server = http.createServer((request, response) => {
    void handleBrowserBridgeRequest(request, response, token, options.dispatch);
  });
  await listen(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Browser bridge did not bind.");
  return {
    url: `http://127.0.0.1:${address.port}/browser-bridge`,
    token,
    stop: () => close(server),
  };
}

export async function handleBrowserBridgeRequest(
  request: IncomingMessage,
  response: ServerResponse,
  token: string,
  dispatch: BrowserBridgeServerOptions["dispatch"],
): Promise<void> {
  if (request.method !== "POST" || request.url !== "/browser-bridge") {
    sendJson(response, 404, { error: "Not found" });
    return;
  }
  if (!authenticateBridgeCaller(request.headers.authorization ?? "", token)) {
    sendJson(response, 401, { error: "Unauthorized" });
    return;
  }
  const controller = new AbortController();
  const onClose = (): void => {
    if (!response.writableEnded) controller.abort();
  };
  response.on("close", onClose);
  try {
    const result = await dispatchBrowserBridgePayload(
      request.headers.authorization ?? "",
      token,
      await readBody(request),
      dispatch,
      controller.signal,
    );
    if (!response.writableEnded) sendJson(response, result.status, result.payload);
  } catch (error) {
    if (!response.writableEnded) {
      sendJson(response, 400, {
        error: publicBridgeError(error),
      });
    }
  } finally {
    response.off("close", onClose);
  }
}

export async function dispatchBrowserBridgePayload(
  authorization: string,
  token: string,
  rawBody: string,
  dispatch: BrowserBridgeServerOptions["dispatch"],
  signal?: AbortSignal,
): Promise<{ status: number; payload: unknown }> {
  const caller = authenticateBridgeCaller(authorization, token);
  if (!caller) {
    return { status: 401, payload: { error: "Unauthorized" } };
  }
  const payload = parsePayload(rawBody);
  // A Browser MCP subprocess's token is derived for its own feature: it may
  // not drive another conversation's browser, nor the scopeless one.
  if (caller.kind === "feature" && payload.feature_id !== caller.featureId) {
    return { status: 403, payload: { error: "This token is scoped to another feature." } };
  }
  const result = signal
    ? await dispatch(payload.tool_name, payload.args, payload.feature_id, signal)
    : await dispatch(payload.tool_name, payload.args, payload.feature_id);
  return { status: 200, payload: result };
}

function parsePayload(raw: string): BrowserBridgeRequestPayload {
  let value: unknown;
  try {
    value = JSON.parse(raw || "{}");
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(BROWSER_ERROR.invalidSyntax);
    throw error;
  }
  const record = requiredRecord(value, "request object");
  return {
    tool_name: requiredString(record.tool_name, "tool_name"),
    args:
      record.args === undefined || record.args === null
        ? {}
        : requiredRecord(record.args, "args object"),
    feature_id: optionalNumber(record.feature_id),
  };
}

const MAX_BODY_BYTES = 1024 * 1024;

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    let bytes = 0;
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      if (bytes > MAX_BODY_BYTES) return;
      bytes += Buffer.byteLength(chunk);
      if (bytes > MAX_BODY_BYTES) {
        reject(new Error(BROWSER_ERROR.tooLarge));
        return;
      }
      body += chunk;
    });
    request.on("end", () => resolve(body));
    request.on("error", reject);
  });
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(payload));
}

function listen(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
