import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import type { PlacementEntry } from "@/api/generated";
import type { LaunchMachineChoice } from "@/lib/mesh/launch-machine-choices";
import { useLaunchMachineStore } from "@/stores/launch-machine-store";
import { render, screen } from "@/test-utils";
import { LaunchMachinePicker } from "./LaunchMachinePicker";
import type { LaunchMachines } from "./useLaunchMachines";

const choice = (overrides: Partial<LaunchMachineChoice>): LaunchMachineChoice => ({
  nodeId: "self",
  name: "laptop",
  isSelf: false,
  block: null,
  provider: "unknown",
  providerLabel: null,
  placement: null,
  ...overrides,
});

const CHOICES: LaunchMachineChoice[] = [
  choice({ nodeId: "self", name: "laptop", isSelf: true }),
  choice({ nodeId: "b", name: "devbox", provider: "signed_out", providerLabel: "Claude Code" }),
  choice({ nodeId: "c", name: "nas", block: "offline" }),
  choice({ nodeId: "d", name: "ci", block: "no_origin" }),
];

function machines(overrides: Partial<LaunchMachines> = {}): LaunchMachines {
  return {
    available: true,
    choices: CHOICES,
    selected: CHOICES[0],
    auto: false,
    placement: { status: "idle" },
    busy: false,
    capabilitiesError: false,
    ...overrides,
  };
}

beforeEach(() => useLaunchMachineStore.setState({ targets: {}, starts: {} }));

describe("LaunchMachinePicker", () => {
  it("names the selected machine and lists every machine with its state", async () => {
    render(<LaunchMachinePicker featureId={5} machines={machines()} />);
    const trigger = screen.getByRole("button", { name: /laptop/ });
    await userEvent.click(trigger);
    expect(screen.getByText("This machine")).toBeInTheDocument();
    expect(screen.getByText("Claude Code is not signed in there")).toBeInTheDocument();
    expect(
      screen.getByText("Offline: your prompt waits here until it is back"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("This project has no git remote, so it can't run on another machine"),
    ).toBeInTheDocument();
    const offline = screen.getByText("nas").closest("[role='menuitem']");
    expect(offline).not.toHaveAttribute("data-disabled");
  });

  it("lets an offline machine be picked: the prompt waits for it", async () => {
    render(<LaunchMachinePicker featureId={5} machines={machines()} />);
    await userEvent.click(screen.getByRole("button", { name: /laptop/ }));
    await userEvent.click(screen.getByText("nas"));
    expect(useLaunchMachineStore.getState().targets[5]).toEqual({ kind: "machine", nodeId: "c" });
  });

  it("picks another machine for the first prompt", async () => {
    render(<LaunchMachinePicker featureId={5} machines={machines()} />);
    await userEvent.click(screen.getByRole("button", { name: /laptop/ }));
    await userEvent.click(screen.getByText("devbox"));
    expect(useLaunchMachineStore.getState().targets[5]).toEqual({ kind: "machine", nodeId: "b" });
  });

  it("holds the pick while a start runs", () => {
    render(<LaunchMachinePicker featureId={5} machines={machines({ busy: true })} />);
    expect(screen.getByRole("button", { name: /laptop/ })).toBeDisabled();
  });

  it("offers Auto first with the machine it chooses, and each machine's reasons or exclusion", async () => {
    const answer = {
      chosen: { node_id: "b", name: "devbox" },
      pinned_node_id: null,
      ranked: [
        placed("b", { name: "devbox", reasons: ["has_project", "less_loaded"] }),
        placed("self", {
          name: "laptop",
          is_self: true,
          reasons: ["will_clone", "requesting_machine"],
        }),
        placed("e", { name: "studio", eligible: false, exclusions: ["provider_signed_out"] }),
      ],
    };
    const choices = [
      CHOICES[0],
      choice({ nodeId: "b", name: "devbox", placement: answer.ranked[0] }),
      choice({ nodeId: "e", name: "studio", placement: answer.ranked[2] }),
    ].map((entry, index) => (index === 0 ? { ...entry, placement: answer.ranked[1] } : entry));
    render(
      <LaunchMachinePicker
        featureId={5}
        machines={machines({ choices, auto: true, placement: { status: "ready", answer } })}
      />,
    );
    const trigger = screen.getByRole("button", { name: /Auto · devbox/ });
    await userEvent.click(trigger);
    const items = screen.getAllByRole("menuitem");
    expect(items[0]).toHaveTextContent("Autodevbox — has the project, less busy");
    expect(items[1]).toHaveTextContent("laptopwill clone the project, this machine");
    expect(items[3]).toHaveTextContent("studioagent signed out");
    await userEvent.click(screen.getByText("laptop"));
    expect(useLaunchMachineStore.getState().targets[5]).toEqual({
      kind: "machine",
      nodeId: "self",
    });
  });

  it("picks Auto", async () => {
    render(<LaunchMachinePicker featureId={5} machines={machines()} />);
    await userEvent.click(screen.getByRole("button", { name: /laptop/ }));
    expect(screen.getByText("Picks the best machine when you send")).toBeInTheDocument();
    await userEvent.click(screen.getByText("Auto"));
    expect(useLaunchMachineStore.getState().targets[5]).toEqual({ kind: "auto" });
  });
});

function placed(node_id: string, overrides: Partial<PlacementEntry>): PlacementEntry {
  return {
    node_id,
    name: node_id,
    is_self: false,
    eligible: true,
    reasons: [],
    exclusions: [],
    detail: null,
    ...overrides,
  };
}
