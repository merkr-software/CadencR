import { translateUi as t } from "../../src/shared/ui-i18n";
import type { ChildProcessByStdio } from "node:child_process";
import net from "node:net";
import type { Readable, Writable } from "node:stream";
import { isNewerDatabaseStartupFailure } from "./startup-recovery";

const STDERR_TAIL_LINES = 12;
const PHASE_PREFIX = "CADENCR_PHASE ";

/**
 * The packaged service. Its stdin is a pipe Electron never writes to: the
 * service treats end-of-file on it as "the desktop shell is gone" (see
 * `--exit-with-parent`), which holds however Electron exits, crash included.
 */
export type ServiceProcess = ChildProcessByStdio<Writable, Readable, Readable>;

export type SidecarPhase =
  | "starting_service"
  | "waiting_for_service"
  | "backing_up"
  | "backup_failed"
  | "migrating"
  | "optimizing_storage"
  | "compacting_database"
  | "importing_usage"
  | "loading_app";

export interface SidecarStatusUpdate {
  phase: SidecarPhase;
  detail?: string;
}

export function describeStartupFailure(
  baseMessage: string,
  stderrTail: string[],
  exitCode: number | null,
  exitSignal: NodeJS.Signals | null,
): string {
  const newerDatabase = stderrTail.find(isNewerDatabaseStartupFailure);
  if (newerDatabase) return newerDatabase;

  const detail = describeServiceFailure(stderrTail, exitCode, exitSignal);
  return detail ? [baseMessage, detail].join("\n\n") : baseMessage;
}

export function describeServiceFailure(
  stderrTail: string[],
  exitCode: number | null,
  exitSignal: NodeJS.Signals | null,
): string {
  const parts: string[] = [];
  if (exitCode !== null || exitSignal !== null) {
    parts.push(`Service exit: code=${exitCode ?? "null"} signal=${exitSignal ?? "null"}.`);
  }
  if (stderrTail.length > 0) {
    parts.push("Last log lines:");
    parts.push(stderrTail.slice(-STDERR_TAIL_LINES).join("\n"));
  }
  return parts.join("\n");
}

export async function assertPortAvailable(port: number): Promise<void> {
  const available = await isPortAvailable(port);
  if (!available) {
    throw new Error(
      t(
        "system.service.busyPort",
        "cadencr-service cannot start because 127.0.0.1:{{port}} is already in use. A headless Cadencr started with `cadencr serve` uses this port: stop it, or quit the other program using it.",
        { port },
      ),
    );
  }
}

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(port, "127.0.0.1");
  });
}

export function pumpLogs(
  child: ServiceProcess,
  onStatus: (update: SidecarStatusUpdate) => void,
  stderrTail: string[],
  onStdout: (line: string) => void,
): void {
  forwardStream(child.stdout, "info", (line) => {
    onStdout(line);
    const phaseUpdate = parsePhaseLine(line);
    if (phaseUpdate) onStatus(phaseUpdate);
  });
  forwardStream(child.stderr, "warn", (line) => recordStderrLine(stderrTail, line));
}

export function recordStderrLine(stderrTail: string[], line: string): void {
  stderrTail.push(line);
  if (stderrTail.length > STDERR_TAIL_LINES * 2) {
    stderrTail.splice(0, stderrTail.length - STDERR_TAIL_LINES);
  }
}

function forwardStream(
  stream: Readable,
  level: "info" | "warn",
  onLine: (line: string) => void,
): void {
  const log = level === "info" ? console.info : console.warn;
  let buffer = "";
  stream.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex).replace(/\r$/, "");
      buffer = buffer.slice(newlineIndex + 1);
      if (line.length > 0) {
        log(`[cadencr-service] ${line}`);
        onLine(line);
      }
      newlineIndex = buffer.indexOf("\n");
    }
  });
  stream.on("end", () => {
    if (buffer.length > 0) {
      log(`[cadencr-service] ${buffer}`);
      onLine(buffer);
    }
  });
}

export function parsePhaseLine(line: string): SidecarStatusUpdate | null {
  if (!line.startsWith(PHASE_PREFIX)) return null;
  const rest = line.slice(PHASE_PREFIX.length).trim();
  const spaceIdx = rest.indexOf(" ");
  const name = spaceIdx === -1 ? rest : rest.slice(0, spaceIdx);
  const detail = spaceIdx === -1 ? "" : rest.slice(spaceIdx + 1).trim();
  switch (name) {
    case "backing_up":
      return { phase: "backing_up", detail: detail || undefined };
    case "backup_failed":
      return { phase: "backup_failed", detail: detail || undefined };
    case "migrating":
      return { phase: "migrating", detail: detail || undefined };
    case "optimizing_storage":
      return { phase: "optimizing_storage", detail: detail || undefined };
    case "compacting_database":
      return { phase: "compacting_database", detail: detail || undefined };
    case "importing_usage":
      return { phase: "importing_usage", detail: detail || undefined };
    default:
      return null;
  }
}

/**
 * How long a SIGTERM'd service gets before SIGKILL. Its orderly stop records
 * the turns it cuts off, drains HTTP for up to 3 s alongside the runtime
 * teardown, then joins the stream readers and flushes usage writes: measured
 * at up to ~7 s with agents running. A SIGKILL inside that window turns a
 * clean quit into the crash-recovery path, so the bound leaves a margin.
 */
export const SERVICE_STOP_GRACE_MS = 15_000;

export async function stopChild(
  child: ServiceProcess,
  graceMs: number = SERVICE_STOP_GRACE_MS,
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const termSent = child.kill("SIGTERM");
  if (!termSent && !(await waitForExit(child, 100))) {
    throw new Error(
      t("system.service.termRejected", "cadencr-service rejected SIGTERM and is still running"),
    );
  }
  if (await waitForExit(child, graceMs)) return;
  console.warn(`cadencr-service did not stop within ${graceMs} ms of SIGTERM: sending SIGKILL`);
  if (child.exitCode === null && child.signalCode === null) {
    const killSent = child.kill("SIGKILL");
    if (!killSent && !(await waitForExit(child, 100))) {
      throw new Error(
        t("system.service.killRejected", "cadencr-service rejected SIGKILL and is still running"),
      );
    }
  }
  if (!(await waitForExit(child, 2_000))) {
    throw new Error(t("system.service.killFailed", "cadencr-service did not exit after SIGKILL"));
  }
}

function waitForExit(child: ServiceProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      child.off("exit", onExit);
      resolve(false);
    }, timeoutMs);
    const onExit = (): void => {
      clearTimeout(timeout);
      resolve(true);
    };
    child.once("exit", onExit);
  });
}
