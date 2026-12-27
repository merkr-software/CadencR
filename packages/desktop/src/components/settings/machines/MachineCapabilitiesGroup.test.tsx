import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NodeCapabilities, NodeInfo } from "@/api/generated";
import { render, screen } from "@/test-utils";
import { MachineCapabilitiesGroup } from "./MachineCapabilitiesGroup";

const mocks = vi.hoisted(() => ({
  mutate: vi.fn(),
  state: { isPending: false, isError: false, error: null as Error | null },
}));

vi.mock("@/api/generated", () => ({
  getGetSelfNodeQueryKey: () => ["/api/mesh/self"],
  useRefreshSelfCapabilities: () => ({ mutate: mocks.mutate, ...mocks.state }),
}));

function node(capabilities: NodeCapabilities | null): NodeInfo {
  return {
    id: "6f1c2b9e-5a40-4a8e-9a3b-1c2d3e4f5a6b",
    name: "Studio",
    os: "macos",
    arch: "aarch64",
    cadencr_version: "0.18.0",
    headless: false,
    is_self: true,
    base_url: null,
    capabilities,
    last_seen_at: null,
    created_at: "2026-12-11 10:00:00",
    updated_at: "2026-12-11 10:00:00",
  };
}

const provider = {
  label: "",
  installed: true,
  version: null,
  authenticated: null,
  detail: null,
} satisfies Omit<NodeCapabilities["providers"][number], "id">;

describe("MachineCapabilitiesGroup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.state = { isPending: false, isError: false, error: null };
  });

  it("gives each provider its sign-in state and does not probe again", () => {
    render(
      <MachineCapabilitiesGroup
        node={node({
          providers: [
            { ...provider, id: "claude-code", label: "Claude Code", authenticated: true },
            { ...provider, id: "codex", label: "Codex", authenticated: false },
            { ...provider, id: "opencode", label: "OpenCode", detail: "No stored credentials" },
            { ...provider, id: "cursor", label: "Cursor", installed: false },
          ],
          git: { available: true, version: "2.54.0", detail: null },
          can_execute: true,
          probed_at: new Date().toISOString(),
        })}
      />,
    );
    expect(screen.getByText("Ready")).toBeInTheDocument();
    expect(screen.getByText("Connected")).toBeInTheDocument();
    expect(screen.getByText("Not connected").closest("[data-tone]")).toHaveAttribute(
      "data-tone",
      "action",
    );
    expect(screen.getByText("Unknown")).toBeInTheDocument();
    expect(screen.getByText("No stored credentials")).toBeInTheDocument();
    expect(screen.getByText("Not installed")).toBeInTheDocument();
    expect(screen.getByText("2.54.0")).toBeInTheDocument();
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it("joins the startup probe once while the machine has no capabilities yet", () => {
    const { rerender } = render(<MachineCapabilitiesGroup node={node(null)} />);
    rerender(<MachineCapabilitiesGroup node={node(null)} />);
    expect(screen.getByText("Checking agent providers and Git…")).toBeInTheDocument();
    expect(mocks.mutate).toHaveBeenCalledTimes(1);
  });

  it("says so when the first probe fails instead of checking forever", () => {
    mocks.state = { isPending: false, isError: true, error: new Error("probe crashed") };
    render(<MachineCapabilitiesGroup node={node(null)} />);
    expect(screen.getByText("Could not check this machine: probe crashed")).toBeInTheDocument();
    expect(screen.queryByText("Checking agent providers and Git…")).not.toBeInTheDocument();
  });

  it("says why a machine cannot run agents", () => {
    render(
      <MachineCapabilitiesGroup
        node={node({
          providers: [],
          git: { available: false, version: null, detail: "git: command not found" },
          can_execute: false,
          probed_at: new Date().toISOString(),
        })}
      />,
    );
    expect(screen.getByText("Not ready")).toBeInTheDocument();
    expect(screen.getByText("Not found")).toBeInTheDocument();
    expect(screen.getByText("git: command not found")).toBeInTheDocument();
  });
});
