import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduleTarget } from "@/api/generated";
import { render, screen } from "@/test-utils";
import { INITIAL_MACHINE_REGISTRY, useMachineRegistryStore } from "@/stores/machine-registry-store";
import { scheduleMachineName, scheduleMachineOptions } from "./schedule-machine";
import { ScheduleMachineField } from "./ScheduleMachineField";

const MACHINES = {
  "node-b": { nodeId: "node-b", name: "devbox", connection: "online", baseUrl: "https://b" },
  "node-c": { nodeId: "node-c", name: "nas", connection: "offline", baseUrl: null },
} as never;

const TARGET: ScheduleTarget = { kind: "new_conversation", project_id: 1 };

beforeEach(() => {
  useMachineRegistryStore.setState({ ...INITIAL_MACHINE_REGISTRY });
});

describe("scheduleMachineOptions", () => {
  it("lists paired machines with their state, and keeps an unpaired target", () => {
    expect(scheduleMachineOptions(["node-b", "node-c"], MACHINES, "gone")).toEqual([
      { value: "node-b", name: "devbox", offline: false },
      { value: "node-c", name: "nas", offline: true },
      { value: "gone", name: "gone", offline: true },
    ]);
    expect(scheduleMachineName(null, MACHINES, "Auto")).toBeNull();
    expect(scheduleMachineName("auto", MACHINES, "Auto")).toBe("Auto");
    expect(scheduleMachineName("node-c", MACHINES, "Auto")).toBe("nas");
  });
});

describe("ScheduleMachineField", () => {
  it("stays hidden without another machine", () => {
    render(<ScheduleMachineField value={TARGET} onChange={vi.fn()} />);
    expect(screen.queryByRole("combobox", { name: "Machine" })).not.toBeInTheDocument();
  });

  it("names the target machine and says an offline one makes runs wait", () => {
    useMachineRegistryStore.setState({ peerIds: ["node-b", "node-c"], machines: MACHINES });
    render(<ScheduleMachineField value={{ ...TARGET, node: "node-c" }} onChange={vi.fn()} />);
    expect(screen.getByRole("combobox", { name: "Machine" })).toHaveTextContent("nas (offline)");
    expect(screen.getByText(/Offline now: a run waits for it here/)).toBeInTheDocument();
  });

  it("explains that Auto never falls back to this machine", () => {
    useMachineRegistryStore.setState({ peerIds: ["node-b"], machines: MACHINES });
    render(<ScheduleMachineField value={{ ...TARGET, node: "auto" }} onChange={vi.fn()} />);
    expect(screen.getByRole("combobox", { name: "Machine" })).toHaveTextContent("Auto");
    expect(screen.getByText(/the run fails rather than running here/)).toBeInTheDocument();
  });
});
