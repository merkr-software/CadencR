import { isAxiosError } from "axios";
import { apiErrorCode, apiErrorMessage } from "@/lib/api-errors";

/**
 * How this client reaches another machine:
 * - `connecting`: a first answer, or a reconnect, is on its way;
 * - `online`: its last answer came back;
 * - `offline`: it does not answer (stopped, asleep, out of reach);
 * - `cert_untrusted`: a browser could not reach it although the mesh hears it,
 *   which is how a certificate the browser has not accepted yet shows (a page
 *   cannot tell the two apart);
 * - `revoked`: it refused this device for good, until the bundle provisions a
 *   new identity;
 * - `error`: anything else it or the mesh answered (no token, refused).
 */
export type MachineConnection =
  | "connecting"
  | "online"
  | "offline"
  | "cert_untrusted"
  | "revoked"
  | "error";

export interface MachineProblem {
  code: string | null;
  message: string;
}

export interface MachineStatus {
  connection: MachineConnection;
  problem: MachineProblem | null;
}

/** What the device bundle says of a machine, as far as reaching it goes. */
export interface BundleReach {
  online: boolean;
  urls: readonly string[];
  hasToken: boolean;
  error: MachineProblem | null;
}

export type MachineEvent =
  | { type: "bundle"; reach: BundleReach }
  | { type: "answered" }
  /** The user asked to try again: the answer, or a failure, follows. */
  | { type: "retrying" }
  | { type: "failed"; failure: MachineFailure }
  | { type: "socket_dropped"; opened: boolean; browser: boolean; bundleOnline: boolean };

export interface MachineFailure {
  connection: MachineConnection;
  problem: MachineProblem;
}

const REVOKED_CODES: ReadonlySet<string> = new Set(["MESH_DEVICE_REVOKED", "MESH_NODE_REVOKED"]);
/** Answers that mean "not now": the machine is starting up or shedding load. */
const TRANSIENT_CODES: ReadonlySet<string> = new Set(["MESH_GATE_CLOSED"]);

export const INITIAL_MACHINE_STATUS: MachineStatus = { connection: "connecting", problem: null };

/** The state a machine starts from (and returns to) when the bundle describes it. */
function statusFromBundle(reach: BundleReach): MachineStatus {
  if (reach.error) {
    const offline = reach.error.code === "MESH_PEER_UNREACHABLE";
    return { connection: offline ? "offline" : "error", problem: reach.error };
  }
  if (reach.urls.length === 0) return { connection: "offline", problem: null };
  if (!reach.hasToken) return { connection: "error", problem: null };
  return { connection: "connecting", problem: null };
}

/**
 * A machine's next state. Pure, so the registry and its tests read the same
 * rules: the bundle resets what it knows, an answer means online, a failure
 * says what it was, and a dropped socket waits for its reconnect unless it
 * never opened (then it is a failure to reach the machine).
 */
export function reduceMachineStatus(previous: MachineStatus, event: MachineEvent): MachineStatus {
  switch (event.type) {
    case "bundle": {
      const fromBundle = statusFromBundle(event.reach);
      // A machine that answers stays online while the bundle still lets us reach it.
      if (fromBundle.connection === "connecting" && previous.connection === "online") {
        return previous;
      }
      return fromBundle;
    }
    case "answered":
      return previous.connection === "online" && previous.problem === null
        ? previous
        : { connection: "online", problem: null };
    case "retrying":
      return previous.connection === "online"
        ? previous
        : { connection: "connecting", problem: null };
    case "failed":
      return { connection: event.failure.connection, problem: event.failure.problem };
    case "socket_dropped": {
      if (event.opened) return { connection: "connecting", problem: null };
      // A refused token fails the upgrade too: what the request said stands.
      if (previous.connection === "revoked" || previous.connection === "error") return previous;
      return {
        connection: unreachableConnection(event.browser, event.bundleOnline),
        problem: null,
      };
    }
  }
}

/**
 * A machine that does not answer at all. A browser that cannot reach a machine
 * the mesh hears from is most likely refusing its certificate; anywhere else
 * (the desktop app pins it) the machine is out of reach.
 */
function unreachableConnection(browser: boolean, bundleOnline: boolean): MachineConnection {
  return browser && bundleOnline ? "cert_untrusted" : "offline";
}

/** What a failed request to a machine says about it. */
export function classifyMachineFailure(
  error: unknown,
  context: { browser: boolean; bundleOnline: boolean },
): MachineFailure {
  const message = apiErrorMessage(error, "");
  // Not a request that failed (an answer this client cannot read): the machine answered.
  if (!isAxiosError(error)) return { connection: "error", problem: { code: null, message } };
  const status = error.response?.status;
  if (status === undefined) {
    return {
      connection: unreachableConnection(context.browser, context.bundleOnline),
      problem: { code: null, message },
    };
  }
  const code = apiErrorCode(error);
  const problem = { code, message };
  if (code !== null && REVOKED_CODES.has(code)) {
    return { connection: "revoked", problem };
  }
  if (status === 401 || status === 403) return { connection: "error", problem };
  if (status === 429 || (code !== null && TRANSIENT_CODES.has(code))) {
    return { connection: "connecting", problem };
  }
  return { connection: "error", problem };
}

/** Where a browser opens a machine to accept its certificate. */
export function certificateUrl(machine: {
  baseUrl: string | null;
  urls: readonly string[];
}): string | null {
  return machine.baseUrl ?? machine.urls[0] ?? null;
}

/** Whether this client can ask the machine for anything now. */
export function isMachineReachable(connection: MachineConnection): boolean {
  return connection === "online" || connection === "connecting";
}
