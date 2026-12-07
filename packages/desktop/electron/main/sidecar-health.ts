import { translateUi as t } from "../../src/shared/ui-i18n";
import type { SidecarPhase } from "./sidecar";

const HEALTH_INTERVAL_MS = 500;
const DATABASE_HEALTH_INTERVAL_MS = 5_000;
const NORMAL_PHASE_TIMEOUT_MS = 2 * 60 * 1_000;
const DEV_SERVICE_TIMEOUT_MS = 10 * 60 * 1_000;
const DATABASE_STALL_TIMEOUT_MS = 30 * 60 * 1_000;
const DATABASE_ABSOLUTE_TIMEOUT_MS = 2 * 60 * 60 * 1_000;

interface HealthBody {
  service?: string;
}

export interface StartupWatchdog {
  phase: SidecarPhase;
  phaseStartedAt: number;
  lastProgressAt: number;
}

interface StartupPolicy {
  stallTimeoutMs: number;
  absoluteTimeoutMs: number;
  healthIntervalMs: number;
}

function startupPolicy(phase: SidecarPhase): StartupPolicy {
  switch (phase) {
    case "waiting_for_service":
      return {
        stallTimeoutMs: DEV_SERVICE_TIMEOUT_MS,
        absoluteTimeoutMs: DEV_SERVICE_TIMEOUT_MS,
        healthIntervalMs: HEALTH_INTERVAL_MS,
      };
    case "backing_up":
    case "migrating":
    case "optimizing_storage":
    case "compacting_database":
    case "importing_usage":
      return {
        stallTimeoutMs: DATABASE_STALL_TIMEOUT_MS,
        absoluteTimeoutMs: DATABASE_ABSOLUTE_TIMEOUT_MS,
        healthIntervalMs: DATABASE_HEALTH_INTERVAL_MS,
      };
    default:
      return {
        stallTimeoutMs: NORMAL_PHASE_TIMEOUT_MS,
        absoluteTimeoutMs: NORMAL_PHASE_TIMEOUT_MS,
        healthIntervalMs: HEALTH_INTERVAL_MS,
      };
  }
}

export function createStartupWatchdog(now = Date.now()): StartupWatchdog {
  return { phase: "starting_service", phaseStartedAt: now, lastProgressAt: now };
}

export function recordStartupProgress(
  watchdog: StartupWatchdog,
  phase: SidecarPhase,
  now = Date.now(),
): void {
  if (watchdog.phase !== phase) watchdog.phaseStartedAt = now;
  watchdog.phase = phase;
  watchdog.lastProgressAt = now;
}

export function startupStallTimeoutMs(phase: SidecarPhase): number {
  return startupPolicy(phase).stallTimeoutMs;
}

export function startupAbsoluteTimeoutMs(phase: SidecarPhase): number {
  return startupPolicy(phase).absoluteTimeoutMs;
}

export function startupHealthIntervalMs(phase: SidecarPhase): number {
  return startupPolicy(phase).healthIntervalMs;
}

export function startupWatchdogFailure(watchdog: StartupWatchdog, now = Date.now()): string | null {
  if (now - watchdog.phaseStartedAt >= startupAbsoluteTimeoutMs(watchdog.phase)) {
    return t("system.service.deadline", "Startup deadline exceeded during {{phase}}", {
      phase: watchdog.phase,
    });
  }
  if (now - watchdog.lastProgressAt >= startupStallTimeoutMs(watchdog.phase)) {
    return t("system.service.stalled", "Health check stalled during {{phase}}", {
      phase: watchdog.phase,
    });
  }
  return null;
}

/**
 * Cuts the wait between two health probes short. The packaged service prints
 * `CADENCR_PHASE listening` once its listener is bound; without this, Electron
 * noticed it only at its next poll, up to a whole interval later.
 */
export interface HealthWake {
  /** Probe again now, or right after the probe in flight. */
  wake: () => void;
  /** Resolves after `ms`, or as soon as `wake` is (or was already) called. */
  wait: (ms: number) => Promise<void>;
}

export function createHealthWake(): HealthWake {
  let woken = false;
  let release: (() => void) | null = null;
  return {
    wake: () => {
      woken = true;
      release?.();
    },
    wait: (ms) => {
      if (woken) {
        woken = false;
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          release = null;
          resolve();
        }, ms);
        release = () => {
          clearTimeout(timer);
          release = null;
          woken = false;
          resolve();
        };
      });
    },
  };
}

export async function waitForHealthy(
  baseUrl: string,
  authToken: string,
  hasExited: () => boolean,
  watchdog: StartupWatchdog,
  wake: HealthWake = createHealthWake(),
): Promise<void> {
  const url = `${baseUrl}/api/health`;
  let retry = 0;
  while (true) {
    const failure = startupWatchdogFailure(watchdog);
    if (failure)
      throw new Error(
        t("system.service.healthFailureAt", "{{failure}} at {{url}}", { failure, url: baseUrl }),
      );
    if (hasExited()) {
      throw new Error(
        t(
          "system.service.exitedBeforeHealthy",
          "cadencr-service exited before passing health check at {{url}}",
          { url: baseUrl },
        ),
      );
    }
    if (await probeHealth(url, authToken, retry)) return;
    retry += 1;
    await wake.wait(startupHealthIntervalMs(watchdog.phase));
  }
}

class UnexpectedHealthResponder extends Error {}

async function probeHealth(url: string, authToken: string, retry: number): Promise<boolean> {
  try {
    const response = await fetch(url, {
      headers: { "x-cadencr-token": authToken },
      signal: AbortSignal.timeout(2_000),
    });
    if (!response.ok) return false;
    const body = (await response.json()) as HealthBody;
    if (body.service !== "cadencr") {
      throw new UnexpectedHealthResponder(
        t(
          "system.service.unexpectedResponder",
          "Health responder identified itself as '{{service}}'",
          { service: body.service ?? "" },
        ),
      );
    }
    console.info(`Health check passed after ${retry} retries`);
    return true;
  } catch (error) {
    if (error instanceof UnexpectedHealthResponder) throw error;
    return false;
  }
}
