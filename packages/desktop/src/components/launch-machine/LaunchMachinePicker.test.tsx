import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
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
    expect(screen.getByText("Offline")).toBeInTheDocument();
    expect(
      screen.getByText("This project has no git remote, so it can't run on another machine"),
    ).toBeInTheDocument();
    const offline = screen.getByText("nas").closest("[role='menuitem']");
    expect(offline).toHaveAttribute("data-disabled");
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
});
