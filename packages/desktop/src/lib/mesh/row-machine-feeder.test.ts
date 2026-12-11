import { afterEach, describe, expect, it } from "vitest";
import type { Feature } from "@/api/generated";
import type { MachineConnection } from "@/lib/mesh/machine-state";
import {
  INITIAL_MACHINE_REGISTRY,
  useMachineRegistryStore,
  type RegistryMachine,
} from "@/stores/machine-registry-store";
import { useRowMachineStore } from "@/stores/row-machine-store";
import { startRowMachineFeeder } from "./row-machine-feeder";

function machine(
  nodeId: string,
  name: string,
  connection: MachineConnection = "online",
  isSelf = false,
): RegistryMachine {
  return {
    nodeId,
    name,
    isSelf,
    bundleOnline: true,
    urls: [],
    fingerprint: null,
    connection,
    problem: null,
    baseUrl: null,
  };
}

const features = [
  { id: 5, uuid: "u-5" },
  { id: 6, uuid: "u-6" },
] as Feature[];

function registry(connection: MachineConnection = "online") {
  return {
    ...INITIAL_MACHINE_REGISTRY,
    selfId: "self",
    peerIds: ["box"],
    machines: {
      self: machine("self", "laptop", "online", true),
      box: machine("box", "devbox-01", connection),
    },
    snapshots: { box: { projects: [], features, fetchedAt: 0, cached: false } },
  };
}

let stop: () => void = () => {};
afterEach(() => {
  stop();
  useMachineRegistryStore.setState(INITIAL_MACHINE_REGISTRY);
  useRowMachineStore.setState({ self: null, machines: new Map() });
});

describe("startRowMachineFeeder", () => {
  it("names this machine and keys the others' conversations by uuid", () => {
    useMachineRegistryStore.setState(registry());
    stop = startRowMachineFeeder();
    const { self, machines } = useRowMachineStore.getState();
    expect(self).toEqual({ id: "self", name: "laptop", isSelf: true, online: true });
    expect([...machines.keys()]).toEqual(["u-5", "u-6"]);
    expect(machines.get("u-5")).toEqual({
      id: "box",
      name: "devbox-01",
      isSelf: false,
      online: true,
    });
  });

  it("publishes a new map only when a machine's entry changes", () => {
    useMachineRegistryStore.setState(registry());
    stop = startRowMachineFeeder();
    const first = useRowMachineStore.getState().machines;

    // A refetch with the same rows: same map.
    useMachineRegistryStore.setState(registry());
    expect(useRowMachineStore.getState().machines).toBe(first);

    useMachineRegistryStore.setState(registry("offline"));
    const next = useRowMachineStore.getState().machines;
    expect(next).not.toBe(first);
    expect(next.get("u-6")?.online).toBe(false);
  });
});
