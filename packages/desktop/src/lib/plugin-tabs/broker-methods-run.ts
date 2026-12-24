import type { BackendRequestResult, ExecProcess, ExecRunResult } from "@cadencr/tab-sdk/protocol";
import { z } from "zod";

import { unexpectedShape } from "./broker-errors";
import { MAX_RELAY_BODY_BYTES, SELF, jsonText, readJson } from "./broker-http";
import {
  NULL_OUTCOME,
  parseParams,
  type BrokerRuntime,
  type MethodHandler,
} from "./broker-runtime";

/**
 * The tab levels past the page (docs/CUSTOM_TABS.md §4.6, §4.7): `exec.run`
 * for a tab that lists `commands`, `backend.request` for one that ships a
 * `backend`. Only the request's shape is checked here; the service owns every
 * bound and enforces both against the consented manifest, so a refused
 * attempt shows in the tab's Activity instead of vanishing in the renderer.
 */

const execSchema = z.object({
  program: z.string(),
  args: z.array(z.string()).optional(),
  timeoutMs: z.number().int().optional(),
});

const backendSchema = z.object({
  method: z.string(),
  params: z.unknown().optional(),
  timeoutMs: z.number().int().optional(),
});

const execResultSchema = z.object({
  exit_code: z.number().int().nullable(),
  success: z.boolean(),
  stdout: z.string(),
  stderr: z.string(),
  duration_ms: z.number(),
});

const processSchema = z
  .object({
    id: z.string(),
    program: z.string(),
    args: z.array(z.string()),
    pid: z.number().int(),
    state: z.enum(["running", "stopping", "exited"]),
    started_at: z.string(),
    ended_at: z.string().nullish(),
    end_reason: z
      .enum(["exited", "stopped_by_page", "stopped_by_user", "revoked", "quit", "stop_failed"])
      .nullish(),
    exit_code: z.number().int().nullish(),
    output: z.array(z.string()),
  })
  .transform(({ started_at, ended_at, end_reason, exit_code, ...process }): ExecProcess => ({
    ...process,
    startedAt: started_at,
    endedAt: ended_at ?? null,
    endReason: end_reason ?? null,
    exitCode: exit_code ?? null,
  }));

const backendResultSchema = z.object({
  result: z.unknown().optional(),
  error: z.object({ code: z.string(), message: z.string() }).optional(),
});

async function execRun(params: unknown, runtime: BrokerRuntime) {
  const request = parseParams(execSchema, params, "exec.run");
  const response = await runtime.http.sendOk({
    method: "POST",
    path: `${SELF}/exec`,
    body: jsonText(
      { program: request.program, args: request.args ?? [], timeout_ms: request.timeoutMs },
      MAX_RELAY_BODY_BYTES,
      "exec.run",
    ),
    contentType: "application/json",
  });
  const parsed = execResultSchema.safeParse(await readJson(response));
  if (!parsed.success) throw unexpectedShape("exec.run");
  const { exit_code, success, stdout, stderr, duration_ms } = parsed.data;
  const result: ExecRunResult = {
    exitCode: exit_code,
    success,
    stdout,
    stderr,
    durationMs: duration_ms,
  };
  return { result };
}

/** The page's long-running commands (docs/CUSTOM_TABS.md §11.5), under its own token. */
const PROCESSES = `${SELF}/processes`;

async function execStart(params: unknown, runtime: BrokerRuntime) {
  const { program, args = [] } = parseParams(
    execSchema.pick({ program: true, args: true }),
    params,
    "exec.start",
  );
  const response = await runtime.http.sendOk({
    method: "POST",
    path: PROCESSES,
    body: jsonText({ program, args }, MAX_RELAY_BODY_BYTES, "exec.start"),
    contentType: "application/json",
  });
  const parsed = processSchema.safeParse(await readJson(response));
  if (!parsed.success) throw unexpectedShape("exec.start");
  return { result: parsed.data };
}

async function execList(_params: unknown, runtime: BrokerRuntime) {
  const response = await runtime.http.sendOk({ method: "GET", path: PROCESSES });
  const parsed = z.array(processSchema).safeParse(await readJson(response));
  if (!parsed.success) throw unexpectedShape("exec.list");
  return { result: parsed.data };
}

async function execStop(params: unknown, runtime: BrokerRuntime) {
  const { id } = parseParams(z.object({ id: z.string().min(1) }), params, "exec.stop");
  await runtime.http.sendOk({
    method: "DELETE",
    path: `${PROCESSES}/${encodeURIComponent(id)}`,
  });
  return NULL_OUTCOME;
}

async function backendRequest(params: unknown, runtime: BrokerRuntime) {
  const request = parseParams(backendSchema, params, "backend.request");
  if (runtime.plugin.backendProtocol === 2) {
    const result = await runtime.streams.backendRequest(
      {
        method: request.method,
        params: request.params ?? null,
        timeout_ms: request.timeoutMs,
      },
      (request.timeoutMs ?? 30_000) + 5_000,
    );
    const parsed = backendResultSchema.safeParse(result);
    if (!parsed.success) throw unexpectedShape("backend.request");
    return { result: parsed.data as BackendRequestResult };
  }
  const response = await runtime.http.sendOk({
    method: "POST",
    path: `${SELF}/backend`,
    body: jsonText(
      { method: request.method, params: request.params ?? null, timeout_ms: request.timeoutMs },
      MAX_RELAY_BODY_BYTES,
      "backend.request",
    ),
    contentType: "application/json",
  });
  const parsed = backendResultSchema.safeParse(await readJson(response));
  if (!parsed.success) throw unexpectedShape("backend.request");
  // The backend's own JSON goes to the guest as is.
  return { result: parsed.data as BackendRequestResult };
}

export const RUN_METHODS: Readonly<Record<string, MethodHandler>> = {
  "exec.run": execRun,
  "exec.start": execStart,
  "exec.list": execList,
  "exec.stop": execStop,
  "backend.request": backendRequest,
  "backend.subscribe": async (params, runtime) => {
    const { topic, ackResync } = parseParams(
      z.object({
        topic: z
          .string()
          .min(1)
          .refine((name) => new TextEncoder().encode(name).length <= 128 && !/\p{Cc}/u.test(name)),
        ackResync: z.boolean().optional(),
      }),
      params,
      "backend.subscribe",
    );
    const subscriptionId = await runtime.streams.subscribe("backend.events", { topic }, true);
    runtime.nativeDelivery.register(subscriptionId, ackResync === true);
    return { result: { subscriptionId } };
  },
  "backend.unsubscribe": async (params, runtime) => {
    const { subscriptionId } = parseParams(
      z.object({ subscriptionId: z.string().startsWith("b") }),
      params,
      "backend.unsubscribe",
    );
    runtime.streams.unsubscribe(subscriptionId);
    runtime.nativeDelivery.release(subscriptionId);
    return { result: null };
  },
  "backend.ack": async (params, runtime) => {
    const ack = parseParams(
      z.union([
        z.strictObject({ subscriptionId: z.string(), seq: z.number().int().positive() }),
        z.strictObject({ subscriptionId: z.string(), resyncId: z.number().int().positive() }),
      ]),
      params,
      "backend.ack",
    );
    if ("seq" in ack) runtime.nativeDelivery.ack(ack.subscriptionId, ack.seq);
    else runtime.nativeDelivery.ackResync(ack.subscriptionId, ack.resyncId);
    return { result: null };
  },
};
