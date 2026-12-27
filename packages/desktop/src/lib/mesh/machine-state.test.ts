import { AxiosError, AxiosHeaders, type AxiosResponse } from "axios";
import { describe, expect, it } from "vitest";
import {
  classifyMachineFailure,
  INITIAL_MACHINE_STATUS,
  isMachineReachable,
  reduceMachineStatus,
  type BundleReach,
  type MachineStatus,
} from "./machine-state";

const reach = (overrides: Partial<BundleReach> = {}): BundleReach => ({
  online: true,
  urls: ["https://box.local:5004"],
  hasToken: true,
  error: null,
  ...overrides,
});

const online: MachineStatus = { connection: "online", problem: null };

function httpError(status: number, code?: string): AxiosError {
  const response = {
    status,
    data: code ? { error: `refused (${code})`, code } : {},
    statusText: "",
    headers: {},
    config: { headers: new AxiosHeaders() },
  } as AxiosResponse;
  return new AxiosError("request failed", String(status), undefined, undefined, response);
}

describe("reduceMachineStatus", () => {
  it("starts connecting from a bundle that lets this client reach the machine", () => {
    expect(reduceMachineStatus(INITIAL_MACHINE_STATUS, { type: "bundle", reach: reach() })).toEqual(
      { connection: "connecting", problem: null },
    );
  });

  it("keeps an answering machine online across bundle reloads", () => {
    expect(reduceMachineStatus(online, { type: "bundle", reach: reach() })).toBe(online);
  });

  it("reads the bundle's verdict: unreachable is offline, anything else an error", () => {
    const unreachable = { code: "MESH_PEER_UNREACHABLE", message: "no route" };
    expect(
      reduceMachineStatus(online, { type: "bundle", reach: reach({ error: unreachable }) }),
    ).toEqual({ connection: "offline", problem: unreachable });
    const other = { code: "MESH_TOKEN_FAILED", message: "no token" };
    expect(
      reduceMachineStatus(online, { type: "bundle", reach: reach({ error: other }) }).connection,
    ).toBe("error");
  });

  it("is offline without an address and in error without a token", () => {
    const status = INITIAL_MACHINE_STATUS;
    expect(
      reduceMachineStatus(status, { type: "bundle", reach: reach({ urls: [] }) }).connection,
    ).toBe("offline");
    expect(
      reduceMachineStatus(status, { type: "bundle", reach: reach({ hasToken: false }) }).connection,
    ).toBe("error");
  });

  it("goes online on an answer, reusing the same state when nothing changes", () => {
    expect(reduceMachineStatus(INITIAL_MACHINE_STATUS, { type: "answered" })).toEqual(online);
    expect(reduceMachineStatus(online, { type: "answered" })).toBe(online);
  });

  it("only reconnects on a retry: online waits for the answer", () => {
    const offline: MachineStatus = { connection: "offline", problem: null };
    expect(reduceMachineStatus(offline, { type: "retrying" })).toEqual({
      connection: "connecting",
      problem: null,
    });
    expect(reduceMachineStatus(online, { type: "retrying" })).toBe(online);
  });

  it("waits for the reconnect after an open socket drops", () => {
    expect(
      reduceMachineStatus(online, {
        type: "socket_dropped",
        opened: true,
        browser: true,
        bundleOnline: true,
      }).connection,
    ).toBe("connecting");
  });

  it("reads a socket that never opened as an untrusted certificate only in a browser the mesh hears", () => {
    const drop = (browser: boolean, bundleOnline: boolean) =>
      reduceMachineStatus(INITIAL_MACHINE_STATUS, {
        type: "socket_dropped",
        opened: false,
        browser,
        bundleOnline,
      }).connection;
    expect(drop(true, true)).toBe("cert_untrusted");
    expect(drop(true, false)).toBe("offline");
    expect(drop(false, true)).toBe("offline");
  });

  it("keeps what a refused request said when the socket upgrade fails too", () => {
    const problem = { code: "MESH_DEVICE_REVOKED", message: "revoked" };
    for (const connection of ["revoked", "error"] as const) {
      const status = { connection, problem };
      expect(
        reduceMachineStatus(status, {
          type: "socket_dropped",
          opened: false,
          browser: true,
          bundleOnline: true,
        }),
      ).toBe(status);
    }
  });
});

describe("classifyMachineFailure", () => {
  const context = { browser: false, bundleOnline: true };

  it("asks for a new token on 401 and 403", () => {
    for (const status of [401, 403]) {
      expect(classifyMachineFailure(httpError(status), context)).toMatchObject({
        connection: "error",
      });
    }
  });

  it("marks a revoked device or node as revoked, and still asks the bundle", () => {
    for (const code of ["MESH_DEVICE_REVOKED", "MESH_NODE_REVOKED"]) {
      expect(classifyMachineFailure(httpError(403, code), context)).toMatchObject({
        connection: "revoked",
        problem: { code },
      });
    }
  });

  it("treats rate limiting and a closed gate as transient", () => {
    expect(classifyMachineFailure(httpError(429), context)).toMatchObject({
      connection: "connecting",
    });
    expect(classifyMachineFailure(httpError(503, "MESH_GATE_CLOSED"), context).connection).toBe(
      "connecting",
    );
  });

  it("reads no response as offline, or an untrusted certificate in a browser", () => {
    const network = new AxiosError("Network Error", "ERR_NETWORK");
    expect(classifyMachineFailure(network, context).connection).toBe("offline");
    expect(classifyMachineFailure(network, { browser: true, bundleOnline: true }).connection).toBe(
      "cert_untrusted",
    );
  });

  it("reports any other answer as an error", () => {
    expect(classifyMachineFailure(httpError(500), context)).toMatchObject({
      connection: "error",
    });
  });

  it("reports an answer it cannot read as an error, not as an unreachable machine", () => {
    expect(
      classifyMachineFailure(new Error("unexpected list"), { browser: true, bundleOnline: true }),
    ).toMatchObject({ connection: "error" });
  });
});

describe("isMachineReachable", () => {
  it("is true only while online or connecting", () => {
    expect(isMachineReachable("online")).toBe(true);
    expect(isMachineReachable("connecting")).toBe(true);
    for (const connection of ["offline", "cert_untrusted", "revoked", "error"] as const) {
      expect(isMachineReachable(connection)).toBe(false);
    }
  });
});
