import { describe, expect, it } from "vitest";
import type { Feature } from "@/api/generated";
import type { MachineConnection } from "@/lib/mesh/machine-state";
import { parseRemoteConversationPath } from "@/lib/mesh/remote-conversation-route";
import type { RegistryMachine } from "@/stores/machine-registry-store";
import { remoteConversationState } from "./remote-conversation-state";
import type { RemoteConversationTarget } from "./useRemoteConversationTarget";

function machine(connection: MachineConnection): RegistryMachine {
  return {
    nodeId: "box",
    name: "devbox-01",
    isSelf: false,
    bundleOnline: true,
    urls: ["https://10.0.0.5:5004"],
    fingerprint: null,
    connection,
    problem: connection === "error" ? { code: "X", message: "refused" } : null,
    baseUrl: "https://10.0.0.5:5004",
  };
}

const FEATURE = { id: 4, uuid: "u-1", title: "Fix the build" } as Feature;

function target(overrides: Partial<RemoteConversationTarget> = {}): RemoteConversationTarget {
  return {
    bundle: "ready",
    machine: machine("online"),
    feature: FEATURE,
    projectPath: "/work/cadencr",
    snapshotLoaded: true,
    ...overrides,
  };
}

describe("remoteConversationState", () => {
  it("opens the conversation of a reachable machine", () => {
    expect(remoteConversationState(target(), null, false)).toMatchObject({
      kind: "ready",
      feature: FEATURE,
      projectPath: "/work/cadencr",
    });
    expect(
      remoteConversationState(target({ machine: machine("connecting") }), null, false).kind,
    ).toBe("ready");
  });

  it("waits for the bundle, then says a machine is not one of this client's", () => {
    expect(
      remoteConversationState(target({ bundle: "loading", machine: undefined }), null, false),
    ).toEqual({ kind: "finding_machine" });
    expect(
      remoteConversationState(target({ bundle: "failed", machine: undefined }), "boom", false),
    ).toEqual({ kind: "bundle_failed", message: "boom" });
    expect(remoteConversationState(target({ machine: undefined }), null, false)).toEqual({
      kind: "unknown_machine",
    });
  });

  it("keeps an open transcript when its machine drops", () => {
    const offline = target({ machine: machine("offline") });
    expect(remoteConversationState(offline, null, true).kind).toBe("ready");
    expect(remoteConversationState(offline, null, false).kind).toBe("offline");
  });

  it("names each way a machine cannot be reached", () => {
    const state = (connection: MachineConnection) =>
      remoteConversationState(target({ machine: machine(connection) }), null, false);
    expect(state("cert_untrusted")).toMatchObject({
      kind: "cert_untrusted",
      url: "https://10.0.0.5:5004",
    });
    expect(state("revoked").kind).toBe("revoked");
    expect(state("error")).toMatchObject({ kind: "error", problem: { message: "refused" } });
  });

  it("says a conversation is gone only once the machine itself answered", () => {
    const missing = { feature: undefined, projectPath: undefined };
    expect(remoteConversationState(target(missing), null, false).kind).toBe("not_found");
    expect(
      remoteConversationState(target({ ...missing, machine: machine("connecting") }), null, false)
        .kind,
    ).toBe("connecting");
    expect(
      remoteConversationState(target({ ...missing, snapshotLoaded: false }), null, false).kind,
    ).toBe("connecting");
  });
});

describe("parseRemoteConversationPath", () => {
  it("reads the machine and conversation of a remote conversation route", () => {
    expect(parseRemoteConversationPath("/machines/node%3A1/conversations/u-1")).toEqual({
      nodeId: "node:1",
      uuid: "u-1",
    });
  });

  it("ignores every other route", () => {
    expect(parseRemoteConversationPath("/ws-session/ws-feature-1")).toBeNull();
    expect(parseRemoteConversationPath("/machines/box")).toBeNull();
  });
});
