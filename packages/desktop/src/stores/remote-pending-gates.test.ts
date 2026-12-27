// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import type { Feature } from "@/api/generated";
import { remoteRowId } from "@/lib/mesh/remote-row-ids";
import type { RegistryMachine, MachineSnapshot } from "@/stores/machine-registry-store";
import { useMachineRegistryStore } from "@/stores/machine-registry-store";
import {
  newestPendingRow,
  useNewestQuickReplyFeatureId,
} from "@/stores/pending-gate-popover-selectors";
import { usePendingGatePopoverStore } from "@/stores/pending-gate-popover-store";
import { remotePendingGates, useRemotePendingGates } from "@/stores/remote-pending-gates";
import { useRemoteStatusStore } from "@/stores/remote-status-store";
import type { SessionStatusEntry } from "@/stores/session-status-store";
import { useSessionStatusStore } from "@/stores/session-status-store";

const UUID_A = "aaaaaaaa-0000-4000-8000-000000000001";
const UUID_B = "aaaaaaaa-0000-4000-8000-000000000002";

function machine(nodeId: string, connection: RegistryMachine["connection"]): RegistryMachine {
  return { nodeId, name: nodeId, connection } as RegistryMachine;
}

function snapshot(features: Array<[number, string]>): MachineSnapshot {
  return {
    projects: [],
    features: features.map(([id, uuid]) => ({ id, uuid }) as Feature),
    fetchedAt: 0,
    cached: false,
  };
}

function waiting(featureId: number, waitingSinceMs: number, requestId: string): SessionStatusEntry {
  return { status: "question", kind: "permission", featureId, seq: 1, requestId, waitingSinceMs };
}

const SOURCES = {
  byMachine: {
    "node-b": { bySession: { 1: waiting(11, 2_000, "r1"), 2: waiting(12, 5_000, "r2") } },
    "node-c": { bySession: { 1: waiting(11, 9_000, "r3") } },
  },
  machines: { "node-b": machine("node-b", "online"), "node-c": machine("node-c", "offline") },
  snapshots: {
    "node-b": snapshot([
      [11, UUID_A],
      [12, UUID_B],
    ]),
    "node-c": snapshot([[11, "aaaaaaaa-0000-4000-8000-000000000003"]]),
  },
};

describe("remotePendingGates", () => {
  it("lists a reachable machine's waiting rows by their handle, newest first", () => {
    expect(remotePendingGates(SOURCES, new Set())).toEqual([
      { rowId: remoteRowId(UUID_B), waitingSinceMs: 5_000 },
      { rowId: remoteRowId(UUID_A), waitingSinceMs: 2_000 },
    ]);
  });

  it("leaves out plans and conversations no list names yet", () => {
    const unlisted = { ...SOURCES, snapshots: { "node-b": snapshot([[11, UUID_A]]) } };
    expect(remotePendingGates(unlisted, new Set(["r1"]))).toEqual([]);
  });
});

describe("newestPendingRow", () => {
  const remote = [{ rowId: -3, waitingSinceMs: 5_000 }];

  it("prefers the later gate between this machine's and another's", () => {
    expect(newestPendingRow({ 7: waiting(70, 4_000, "l") }, remote)).toBe(-3);
    expect(newestPendingRow({ 7: waiting(70, 6_000, "l") }, remote)).toBe(70);
  });

  it("keeps a local gate with no opening time ahead, and filters both by the queue", () => {
    const local = { 7: { ...waiting(70, 0, "l"), waitingSinceMs: null } };
    expect(newestPendingRow(local, remote)).toBe(70);
    expect(newestPendingRow(local, remote, { accept: (id) => id === -3 })).toBe(-3);
    expect(newestPendingRow({}, remote, { accept: () => false })).toBeNull();
  });
});

describe("useNewestQuickReplyFeatureId", () => {
  beforeEach(() => {
    useSessionStatusStore.setState({ bySession: { 7: waiting(70, 1_000, "l") } });
    usePendingGatePopoverStore.setState({ planRequestIds: new Set() });
    useRemoteStatusStore.setState({ byMachine: {} });
  });

  it("names another machine's row when its request is the newest", () => {
    useMachineRegistryStore.setState({ machines: SOURCES.machines, snapshots: SOURCES.snapshots });
    useRemoteStatusStore.setState({
      byMachine: {
        "node-b": {
          epoch: 1,
          snapshotSeq: 1,
          bySession: SOURCES.byMachine["node-b"].bySession,
          byFeature: { 11: "question", 12: "question" },
        },
      },
    });
    const { result } = renderHook(() => useNewestQuickReplyFeatureId());
    expect(result.current).toBe(remoteRowId(UUID_B));
    // A surface without other machines' rows (the rail) opens this machine's.
    const local = renderHook(() => useNewestQuickReplyFeatureId({ remote: false }));
    expect(local.result.current).toBe(70);
  });

  it("keeps the same list, and renders nobody, while no gate changes", () => {
    useMachineRegistryStore.setState({ machines: SOURCES.machines, snapshots: SOURCES.snapshots });
    const book = (bySession: Record<number, SessionStatusEntry>) => ({
      byMachine: { "node-b": { epoch: 1, snapshotSeq: 1, bySession, byFeature: {} } },
    });
    useRemoteStatusStore.setState(book({ 1: waiting(11, 2_000, "r1") }));
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useRemotePendingGates();
    });
    const first = result.current;
    const rendersBefore = renders;

    act(() => {
      useRemoteStatusStore.setState(
        book({
          1: waiting(11, 2_000, "r1"),
          3: { status: "agent", kind: null, featureId: 12, seq: 2 },
        }),
      );
    });
    expect(result.current).toBe(first);
    expect(renders).toBe(rendersBefore);

    act(() => {
      useRemoteStatusStore.setState(book({}));
    });
    expect(result.current).toEqual([]);
  });

  it("stays on this machine's request while no other machine waits", () => {
    const { result } = renderHook(() => useNewestQuickReplyFeatureId());
    expect(result.current).toBe(70);
  });
});
