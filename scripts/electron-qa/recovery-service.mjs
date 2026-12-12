import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { lsofCommand, parseProcessTable } from "../isolated-qa/processes.mjs";
import { readState, runLayout, writeState } from "../isolated-qa/run.mjs";
import { serviceArgs, spawnService, verifyService } from "../isolated-qa/stack.mjs";
import { cancellation, until } from "./driver.mjs";

// Inspect only the recorded child. Never include the command line (run token)
// in assertion output, even on an identity mismatch.
function inspect(pid) {
  const result = spawnSync(
    "ps",
    ["-ww", "-p", String(pid), "-o", "pid=,ppid=,pgid=,lstart=,command="],
    {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
    },
  );
  if (result.error) throw result.error;
  if (result.status === 1 && !result.stdout.trim() && !result.stderr.trim()) return null;
  assert.equal(result.status, 0, "could not inspect the QA service");
  const rows = parseProcessTable(result.stdout);
  assert.equal(rows.length, 1, "ambiguous QA service identity");
  return rows[0];
}

export function checkedService(state, recorded) {
  const { paths, ports, token } = state;
  for (const run of [state, recorded]) {
    assert.equal(run.status, "ready");
    assert.equal(run.surface, "electron");
    assert.equal(run.starter.pid, process.pid);
    assert.deepEqual(run.paths, runLayout(state.runDir));
  }
  const services = state.processes.filter((p) => p.role === "service");
  assert.equal(services.length, 1);
  const [service] = services;
  const command = join(paths.bin, "cadencr-service");
  assert.equal(service.command, command);
  assert(Number.isSafeInteger(service.pid) && service.pid > 1 && service.pid !== process.pid);
  assert.equal(service.pgid, service.pid);
  assert.deepEqual(recorded.processes, state.processes);
  assert.deepEqual(recorded.ports, ports);
  assert(recorded.token === token && token, "run token changed");
  return service;
}

export function checkIdentity({ paths, ports, token }, service, ownerPid, row) {
  assert.equal(ownerPid, service.pid);
  assert(row && row.pid === service.pid && row.ppid === process.pid, "not the runner's child");
  assert.equal(row.pgid, service.pgid);
  assert.equal(row.startedAt, service.startedAt);
  assert(
    row.command === [service.command, ...serviceArgs(paths, ports, token)].join(" "),
    "wrong service arguments",
  );
}

function crash(state, service) {
  const { pid } = service;
  const listener = spawnSync(
    lsofCommand(),
    ["-nP", "-a", "-p", String(pid), "-iTCP:" + state.ports.service, "-sTCP:LISTEN", "-t"],
    { encoding: "utf8" },
  );
  if (listener.error) throw listener.error;
  assert.equal(listener.status, 0, "service does not own its listener");
  cancellation.signal.throwIfAborted();
  checkIdentity(state, service, Number(listener.stdout.trim()), inspect(pid));
  process.kill(pid, "SIGKILL");
  console.log("Crashed the verified QA service", pid);
}

export async function restartService(state) {
  const { paths: layout, ports, token, processes } = state;
  const service = checkedService(state, readState(state.runDir));
  crash(state, service);
  await until("crashed service exit", () => !inspect(service.pid));

  // Mirror the isolated fixture environment from startStack, keeping Electron
  // and its CDP session alive. Register the replacement before any health wait.
  const env = {
    HOME: layout.app,
    PATH: [layout.bin, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
    LANG: "en_US.UTF-8",
  };
  const record = spawnService({ layout, ports, token, env });
  processes[processes.indexOf(service)] = record;
  writeState(layout, state);
  await verifyService({
    record,
    ports,
    token,
    serviceUrl: state.urls.service,
    timeoutMs: 180_000,
    signal: cancellation.signal,
  });
  console.log("Replacement QA service ready", record.pid);
}
