import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Feature } from "@/api/generated";
import { MachineScope } from "@/lib/mesh/machine-scope";
import { useMachineRegistryStore } from "@/stores/machine-registry-store";
import { useRemoteStatusStore } from "@/stores/remote-status-store";
import { useSessionStatusStore, type SessionStatusEntry } from "@/stores/session-status-store";
import {
  useOpenScopedFeature,
  useScopedFeature,
  useScopedFeatureStatus,
  useScopedSessionStatus,
} from "./useScopedFeature";

const { navigate, openRemote, useGetFeature } = vi.hoisted(() => ({
  navigate: vi.fn(),
  openRemote: vi.fn(),
  useGetFeature: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("@/lib/mesh/remote-conversation-route", () => ({
  useOpenRemoteConversation: () => openRemote,
}));
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useGetFeature,
}));

const UUID = "aaaaaaaa-0000-4000-8000-000000000045";
const REMOTE = { id: 45, uuid: UUID, title: "Remote helper" } as Feature;

function onNodeB({ children }: { children: ReactNode }) {
  return (
    <MachineScope nodeId="node-b" featureId={1}>
      {children}
    </MachineScope>
  );
}

function waiting(featureId: number): SessionStatusEntry {
  return { status: "question", kind: "permission", featureId, seq: 1, requestId: "r" };
}

describe("useScopedFeature", () => {
  beforeEach(() => {
    navigate.mockReset();
    openRemote.mockReset();
    useGetFeature.mockReset().mockReturnValue({
      data: { id: 45, project_id: 6, title: "Local helper" },
      isLoading: false,
      isError: false,
      error: null,
    });
    useMachineRegistryStore.setState({
      snapshots: { "node-b": { projects: [], features: [REMOTE], fetchedAt: 0, cached: false } },
    });
  });

  it("reads another machine's conversation from its list and opens it there", () => {
    const { result } = renderHook(() => useScopedFeature(45), { wrapper: onNodeB });

    expect(result.current.feature).toBe(REMOTE);
    expect(result.current.machine).toBe("node-b");
    expect(useGetFeature).toHaveBeenCalledWith(45, { query: { enabled: false } });
    expect(useGetFeature).not.toHaveBeenCalledWith(45, { query: { enabled: true } });

    act(() => result.current.open?.());
    expect(openRemote).toHaveBeenCalledWith({ nodeId: "node-b", uuid: UUID });
    expect(navigate).not.toHaveBeenCalled();
  });

  it("can't open a conversation that machine does not list", () => {
    const { result } = renderHook(() => useScopedFeature(46), { wrapper: onNodeB });
    expect(result.current.feature).toBeUndefined();
    expect(result.current.open).toBeNull();
  });

  it("reads and opens this machine's conversation outside a machine scope", () => {
    const { result } = renderHook(() => useScopedFeature(45));

    expect(useGetFeature).toHaveBeenCalledWith(45, { query: { enabled: true } });
    expect(result.current.feature).toEqual({ id: 45, project_id: 6, title: "Local helper" });
    expect(result.current.machine).toBeNull();

    act(() => result.current.open?.());
    expect(navigate).toHaveBeenCalled();
    expect(openRemote).not.toHaveBeenCalled();
  });
  it("opens a conversation a block already names without reading it", () => {
    const local = renderHook(() => useOpenScopedFeature(45, 6));
    const unknownProject = renderHook(() => useOpenScopedFeature(45, undefined));
    const there = renderHook(() => useOpenScopedFeature(45, undefined), { wrapper: onNodeB });

    expect(useGetFeature).not.toHaveBeenCalled();
    expect(unknownProject.result.current).toBeNull();
    act(() => local.result.current?.());
    expect(navigate).toHaveBeenCalled();
    act(() => there.result.current?.());
    expect(openRemote).toHaveBeenCalledWith({ nodeId: "node-b", uuid: UUID });
  });
});

describe("scoped status", () => {
  beforeEach(() => {
    useSessionStatusStore.setState({
      bySession: { 1: { status: "agent", kind: null, featureId: 45, seq: 1 } },
      hasSnapshot: true,
    });
    useRemoteStatusStore.setState({
      byMachine: {
        "node-b": {
          epoch: 1,
          snapshotSeq: 1,
          bySession: { 1: waiting(45) },
          byFeature: { 45: "question" },
        },
      },
    });
  });

  it("reads a conversation's status from the book of its machine", () => {
    const remote = renderHook(() => useScopedFeatureStatus(45), { wrapper: onNodeB });
    expect(remote.result.current).toEqual({ status: "question", kind: "permission" });

    const local = renderHook(() => useScopedFeatureStatus(45));
    expect(local.result.current).toEqual({ status: "agent", kind: null });
  });

  it("reads a session's entry from the book of its machine", () => {
    const remote = renderHook(() => useScopedSessionStatus(1), { wrapper: onNodeB });
    expect(remote.result.current).toEqual([waiting(45), true]);

    const unknown = renderHook(() => useScopedSessionStatus(1), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <MachineScope nodeId="node-c" featureId={1}>
          {children}
        </MachineScope>
      ),
    });
    expect(unknown.result.current).toEqual([undefined, false]);

    const local = renderHook(() => useScopedSessionStatus(1));
    expect(local.result.current[0]?.status).toBe("agent");
    expect(local.result.current[1]).toBe(true);
  });
});
