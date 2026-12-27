// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Feature, Project } from "@/api/generated";
import { INITIAL_MACHINE_REGISTRY, useMachineRegistryStore } from "@/stores/machine-registry-store";

const localProjects: Project[] = [1, 2].map((id) => ({
  id,
  name: `p${id}`,
  path: `/p${id}`,
  created_at: "x",
  path_missing: false,
  origin_identity: `github.com/o/p${id}`,
}));
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useListProjects: () => ({ data: localProjects }),
}));

const { useRemoteProjectConversations } = await import("./useRemoteSidebar");

const feature = (id: number, projectId: number, title: string): Feature => ({
  id,
  uuid: `u-${id}`,
  project_id: projectId,
  title,
  status: "active",
  type: "ws-session",
  created_at: "x",
  is_pinned: false,
});

function snapshot(titleOfOne: string) {
  return {
    projects: localProjects.map((project) => ({ ...project })),
    features: [feature(1, 1, titleOfOne), feature(2, 2, "two")],
    fetchedAt: 1,
    cached: false,
  };
}

describe("useRemoteProjectConversations", () => {
  it("re-renders a project only when its own remote rows change", () => {
    useMachineRegistryStore.setState({
      ...INITIAL_MACHINE_REGISTRY,
      bundle: "ready",
      peerIds: ["box"],
      machines: {
        box: {
          nodeId: "box",
          name: "b",
          isSelf: false,
          bundleOnline: true,
          urls: [],
          fingerprint: null,
          connection: "online",
          problem: null,
          baseUrl: "https://b",
        },
      },
      snapshots: { box: snapshot("one") },
    });
    let rendersOfTwo = 0;
    const one = renderHook(() => useRemoteProjectConversations(1));
    const two = renderHook(() => {
      rendersOfTwo += 1;
      return useRemoteProjectConversations(2);
    });
    expect(one.result.current.map((row) => row.feature.title)).toEqual(["one"]);
    const before = rendersOfTwo;

    act(() => {
      useMachineRegistryStore.setState((state) => ({
        snapshots: { ...state.snapshots, box: snapshot("renamed") },
      }));
    });

    expect(one.result.current.map((row) => row.feature.title)).toEqual(["renamed"]);
    expect(two.result.current.map((row) => row.feature.title)).toEqual(["two"]);
    expect(rendersOfTwo).toBe(before);
  });
});
