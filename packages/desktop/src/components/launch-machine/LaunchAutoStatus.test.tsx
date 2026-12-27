import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PlacementAnswer } from "@/api/generated";
import type { LaunchMachineChoice } from "@/lib/mesh/launch-machine-choices";
import { useLaunchMachineStore } from "@/stores/launch-machine-store";
import { render, screen } from "@/test-utils";
import { LaunchAutoStatus } from "./LaunchAutoStatus";
import type { LaunchMachines } from "./useLaunchMachines";

const choice = (nodeId: string, name: string, block: LaunchMachineChoice["block"] = null) => ({
  nodeId,
  name,
  isSelf: nodeId === "self",
  block,
  provider: "unknown" as const,
  providerLabel: null,
  placement: null,
});

function machines(placement: LaunchMachines["placement"]): LaunchMachines {
  const choices = [choice("self", "laptop"), choice("b", "devbox"), choice("c", "nas", "offline")];
  return {
    available: true,
    choices,
    selected: choices[0],
    auto: true,
    placement,
    busy: false,
    capabilitiesError: false,
  };
}

const BLOCKED: PlacementAnswer = {
  chosen: null,
  pinned_node_id: null,
  ranked: [
    {
      node_id: "self",
      name: "laptop",
      is_self: true,
      eligible: false,
      reasons: [],
      exclusions: ["provider_signed_out"],
      detail: null,
    },
    {
      node_id: "b",
      name: "devbox",
      is_self: false,
      eligible: false,
      reasons: [],
      exclusions: ["at_capacity"],
      detail: null,
    },
    {
      node_id: "c",
      name: "nas",
      is_self: false,
      eligible: false,
      reasons: [],
      exclusions: ["offline"],
      detail: null,
    },
  ],
};

beforeEach(() => useLaunchMachineStore.setState({ targets: {}, starts: {} }));

describe("LaunchAutoStatus", () => {
  it("names the machine Auto chooses and why", () => {
    const answer: PlacementAnswer = {
      chosen: { node_id: "b", name: "devbox" },
      pinned_node_id: "b",
      ranked: [
        {
          node_id: "b",
          name: "devbox",
          is_self: false,
          eligible: true,
          reasons: ["pinned", "has_project"],
          exclusions: [],
          detail: null,
        },
      ],
    };
    render(<LaunchAutoStatus featureId={5} machines={machines({ status: "ready", answer })} />);
    expect(screen.getByRole("note")).toHaveTextContent("Auto · devbox — pinned, has the project");
  });

  it("says why no machine can take it and offers the machines to pick instead", async () => {
    render(
      <LaunchAutoStatus featureId={5} machines={machines({ status: "ready", answer: BLOCKED })} />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "No machine can take this conversation: laptop (agent signed out) · devbox (at capacity) · nas (offline).",
    );
    // The offline machine cannot be picked.
    expect(screen.queryByRole("button", { name: "nas" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "devbox" }));
    expect(useLaunchMachineStore.getState().targets[5]).toEqual({ kind: "machine", nodeId: "b" });
  });

  it("shows a failed ask with Retry, and a loader while asking", async () => {
    const retry = vi.fn();
    const { rerender } = render(
      <LaunchAutoStatus
        featureId={5}
        machines={machines({ status: "error", error: new Error("boom"), retry })}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalled();
    rerender(<LaunchAutoStatus featureId={5} machines={machines({ status: "loading" })} />);
    expect(screen.getByRole("status")).toHaveTextContent("Choosing a machine…");
  });
});
