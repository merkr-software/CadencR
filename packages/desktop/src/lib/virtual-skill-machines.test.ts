import { describe, expect, it } from "vitest";
import type { MeshNode, NodeCapabilities } from "@/api/generated";
import { skillMachineOptions } from "./virtual-skill-machines";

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
});
