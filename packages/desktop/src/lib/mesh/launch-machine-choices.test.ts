import { describe, expect, it } from "vitest";
import type { MeshNode } from "@/api/generated";
import type { MachineConnection } from "@/lib/mesh/machine-state";
import type { RegistryMachine } from "@/stores/machine-registry-store";
import {
  canQueueFor,
  projectHasOrigin,
  launchMachineChoices,
  selectedLaunchChoice,
  type LaunchChoicesInput,
} from "./launch-machine-choices";

function machine(nodeId: string, connection: MachineConnection, isSelf = false): RegistryMachine {
  return {
    nodeId,
    name: `${nodeId}-name`,
    isSelf,
    bundleOnline: connection === "online",
    urls: ["https://10.0.0.2:5004"],
    fingerprint: null,
    connection,
    problem: null,
    baseUrl: isSelf ? null : "https://10.0.0.2:5004",
  };
}

function node(id: string, capabilities: MeshNode["capabilities"]): MeshNode {
  return {
    id,
    name: id,
    os: "linux",
    arch: "x86_64",
    cadencr_version: "0.18.0",
    headless: true,
    is_self: false,
    linked: true,
    urls: [],
    urls_from_self: true,
    online: true,
    capabilities,
  } as MeshNode;
}

const CAPS = (installed: boolean, authenticated: boolean | null): MeshNode["capabilities"] => ({
  can_execute: true,
  git: { available: true },
  probed_at: "2026-12-11T10:00:00Z",
  providers: [{ id: "claude_code", label: "Claude Code", installed, authenticated }],
});

function input(overrides: Partial<LaunchChoicesInput> = {}): LaunchChoicesInput {
  return {
    selfId: "self",
    peerIds: ["b", "c"],
    machines: {
      self: machine("self", "online", true),
      b: machine("b", "online"),
      c: machine("c", "offline"),
    },
    nodes: undefined,
    hasOrigin: true,
    providerId: "claude_code",
    ...overrides,
  };
}

describe("launchMachineChoices", () => {
  it("lists this machine first, then the paired ones; offline ones stay listed, queueable", () => {
    const choices = launchMachineChoices(input());
    expect(choices.map((choice) => [choice.nodeId, choice.block])).toEqual([
      ["self", null],
      ["b", null],
      ["c", "offline"],
    ]);
    expect(choices[0]?.isSelf).toBe(true);
    expect(choices.map(canQueueFor)).toEqual([false, false, true]);
  });

  it("disables a machine this client cannot reach (certificate, refused token)", () => {
    const choices = launchMachineChoices(
      input({ machines: { ...input().machines, b: machine("b", "cert_untrusted") } }),
    );
    expect(choices[1]?.block).toBe("unreachable");
  });

  it("disables every other machine for a project without a git remote, never this one", () => {
    const choices = launchMachineChoices(input({ hasOrigin: false }));
    // Offline too: it could never get the project once back.
    expect(choices.map((choice) => choice.block)).toEqual([null, "no_origin", "no_origin"]);
    expect(choices.map(canQueueFor)).toEqual([false, false, false]);
  });

  it("flags the selected provider when it is not installed or signed out there", () => {
    const missing = launchMachineChoices(input({ nodes: [node("b", CAPS(false, null))] }));
    expect(missing[1]).toMatchObject({ provider: "not_installed", providerLabel: "Claude Code" });
    const signedOut = launchMachineChoices(input({ nodes: [node("b", CAPS(true, false))] }));
    expect(signedOut[1]?.provider).toBe("signed_out");
    const ready = launchMachineChoices(input({ nodes: [node("b", CAPS(true, true))] }));
    expect(ready[1]?.provider).toBe("ready");
    // Not probed: no warning.
    expect(launchMachineChoices(input())[1]?.provider).toBe("unknown");
  });
});

describe("selectedLaunchChoice", () => {
  it("defaults to the machine this client is served by (the page's machine on a phone)", () => {
    // A phone served by machine b: the registry's self is b.
    const phone = input({
      selfId: "b",
      peerIds: ["self"],
      machines: { b: machine("b", "online", true), self: machine("self", "online") },
    });
    const choices = launchMachineChoices(phone);
    expect(selectedLaunchChoice(choices, undefined, phone.selfId)?.nodeId).toBe("b");
  });

  it("follows the pick", () => {
    const choices = launchMachineChoices(input());
    expect(selectedLaunchChoice(choices, "b", "self")?.nodeId).toBe("b");
  });
});

describe("projectHasOrigin", () => {
  it("needs both the remote URL and its identity", () => {
    const url = "git@github.com:me/app.git";
    expect(projectHasOrigin({ origin_url: url, origin_identity: "github.com/me/app" })).toBe(true);
    expect(projectHasOrigin({ origin_url: url, origin_identity: null })).toBe(false);
    expect(projectHasOrigin({ origin_url: null, origin_identity: "github.com/me/app" })).toBe(
      false,
    );
    expect(projectHasOrigin(undefined)).toBe(false);
  });
});
