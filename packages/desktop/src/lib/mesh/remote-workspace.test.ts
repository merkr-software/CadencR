// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { INITIAL_MACHINE_REGISTRY, useMachineRegistryStore } from "@/stores/machine-registry-store";
import { remoteOnlyReason, useRemoteWorkspace } from "./remote-workspace";

const location = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("@tanstack/react-router", () => ({
  useRouterState: (options?: {
    select?: (state: { location: { pathname: string } }) => unknown;
  }) => {
    const state = { location };
    return options?.select ? options.select(state) : state;
  },
}));

function studio(): void {
  useMachineRegistryStore.setState({
    ...INITIAL_MACHINE_REGISTRY,
    machines: {
      "node-b": {
        nodeId: "node-b",
        name: "Studio",
        isSelf: false,
        bundleOnline: true,
        urls: [],
        fingerprint: null,
        connection: "online",
        problem: null,
        baseUrl: null,
      },
    },
  });
}

describe("useRemoteWorkspace", () => {
  beforeEach(() => {
    useMachineRegistryStore.setState(INITIAL_MACHINE_REGISTRY);
    location.pathname = "/";
  });

  it("is null on this machine's pages", () => {
    location.pathname = "/ws-session/ws-7";
    const { result } = renderHook(() => useRemoteWorkspace());
    expect(result.current).toBeNull();
  });

  it("names the machine that runs the open conversation once the registry knows it", () => {
    location.pathname = "/machines/node-b/conversations/6f1c6f3e";
    const { result } = renderHook(() => useRemoteWorkspace());
    expect(result.current).toEqual({ nodeId: "node-b", machineName: null });
    act(studio);
    expect(result.current).toEqual({ nodeId: "node-b", machineName: "Studio" });
  });

  it("words the reason with the machine's name, or the other machine", () => {
    expect(remoteOnlyReason("Studio")).toBe("Available on Studio, where this conversation runs");
    expect(remoteOnlyReason(null)).toBe(
      "Available on the other machine, where this conversation runs",
    );
  });
});
