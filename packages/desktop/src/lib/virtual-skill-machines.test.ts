import { describe, expect, it } from "vitest";
import type { MeshNode, NodeCapabilities } from "@/api/generated";
import { isSkillMachineDisabled, skillMachineOptions } from "./virtual-skill-machines";

function node(overrides: Partial<MeshNode> & Pick<MeshNode, "id" | "name">): MeshNode {
  return {
    arch: "x86_64",
    cadencr_version: "0.18.0",
    headless: false,
    is_self: false,
    linked: true,
    online: true,
    os: "linux",
    urls: [],
    urls_from_self: true,
    ...overrides,
  };
}

function capabilities(overrides: Partial<NodeCapabilities> = {}): NodeCapabilities {
  return {
    can_execute: true,
    git: { available: true },
    probed_at: "2026-12-11T10:00:00Z",
    providers: [
      { id: "claude-code", label: "Claude Code", installed: true, authenticated: true },
      { id: "codex", label: "Codex", installed: true, authenticated: false },
      { id: "opencode", label: "OpenCode", installed: false },
    ],
    ...overrides,
  };
}

describe("skillMachineOptions", () => {
  it("puts this machine first, then the peers that can take it, then the others", () => {
    const options = skillMachineOptions(
      [
        node({ id: "z", name: "Zeta", online: false }),
        node({ id: "u", name: "Alpha", linked: false }),
        node({ id: "c", name: "Charlie", capabilities: capabilities({ can_execute: false }) }),
        node({ id: "b", name: "Bravo" }),
        node({ id: "s", name: "Studio", is_self: true }),
        node({ id: "a", name: "Able" }),
      ],
      undefined,
    );
    expect(options.map((option) => [option.name, option.unavailable])).toEqual([
      ["Studio", null],
      ["Able", null],
      ["Bravo", null],
      ["Alpha", "unpaired"],
      ["Charlie", "cannotRun"],
      ["Zeta", "offline"],
    ]);
  });

  it("says when the pinned provider would not run on a machine", () => {
    const [peer] = skillMachineOptions(
      [node({ id: "b", name: "B", capabilities: capabilities() })],
      "codex",
    );
    expect(peer.providerGap).toEqual({ label: "Codex", reason: "signedOut" });
    const gaps = ["claude-code", "opencode", "unknown"].map(
      (provider) =>
        skillMachineOptions(
          [node({ id: "b", name: "B", capabilities: capabilities() })],
          provider,
        )[0].providerGap,
    );
    expect(gaps).toEqual([null, { label: "OpenCode", reason: "notInstalled" }, null]);
  });

  it("follows Auto's ranking and disables a peer it excludes, never this machine", () => {
    const nodes = [
      node({ id: "self", name: "Studio", is_self: true }),
      node({ id: "a", name: "Alpha" }),
      node({ id: "z", name: "Zulu" }),
    ];
    const ranked = (id: string, eligible: boolean, extra: object = {}) => ({
      node_id: id,
      name: id,
      is_self: id === "self",
      eligible,
      reasons: [],
      exclusions: [],
      detail: null,
      ...extra,
    });
    const options = skillMachineOptions(nodes, "claude-code", {
      chosen: { node_id: "z", name: "Zulu" },
      pinned_node_id: null,
      ranked: [
        ranked("z", true, { reasons: ["has_project"] }),
        ranked("a", false, { exclusions: ["at_capacity"] }),
        ranked("self", false, { exclusions: ["provider_signed_out"] }),
      ],
    });
    expect(options.map((option) => option.id)).toEqual(["z", "a", "self"]);
    expect(options[0].reasons).toEqual(["has_project"]);
    // Auto's exclusions warn; only an unavailable peer is disabled.
    expect(options.map(isSkillMachineDisabled)).toEqual([false, false, false]);
    expect(options[1].exclusions).toEqual(["at_capacity"]);
  });
});
