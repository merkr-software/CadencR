import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@/api/generated";
import { writeSavedFeature } from "@/lib/saved-feature";
import { renderHookWithQueries } from "@/test-fixtures/render-with-queries";
import { waitFor } from "@/test-utils";
import { proposedProject, useNewConversation } from "./useNewConversation";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  start: vi.fn(),
  listProjects: vi.fn(),
  location: { pathname: "/" } as { pathname: string; search?: { projectId?: number } },
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  useRouter: () => ({ state: mocks }),
}));
vi.mock("@/hooks/useStartConversation", () => ({
  useStartConversation: () => ({ start: mocks.start, isPending: false }),
}));
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  getListProjectsQueryOptions: () => ({
    queryKey: ["projects"],
    queryFn: () => mocks.listProjects(),
  }),
}));

const project = (id: number): Project => ({ id, name: `P${id}`, path: `/p${id}` }) as Project;
const PROJECTS = [project(1), project(2), project(3)];

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.location = { pathname: "/agents" };
  mocks.listProjects.mockResolvedValue(PROJECTS);
});

describe("proposedProject", () => {
  it("takes the project on screen, else the last used, else the first", () => {
    expect(proposedProject(PROJECTS, 3, 2)?.id).toBe(3);
    expect(proposedProject(PROJECTS, null, 2)?.id).toBe(2);
    expect(proposedProject(PROJECTS, null, undefined)?.id).toBe(1);
    expect(proposedProject(PROJECTS, 99, 98)?.id).toBe(1);
    expect(proposedProject([], 1, 1)).toBeUndefined();
  });
});

describe("useNewConversation", () => {
  it("proposes the project of the conversation on screen", async () => {
    writeSavedFeature({ projectId: 2, featureId: 20 });
    mocks.location = { pathname: "/ws-session/ws-30", search: { projectId: 3 } };
    const { result } = renderHookWithQueries(() => useNewConversation());
    result.current.open();
    await waitFor(() => expect(mocks.start).toHaveBeenCalledWith(3));
  });

  it("proposes the last project used from a page that has none, once for two presses", async () => {
    writeSavedFeature({ projectId: 2, featureId: 20 });
    const { result } = renderHookWithQueries(() => useNewConversation());
    result.current.open();
    result.current.open();
    await waitFor(() => expect(mocks.start).toHaveBeenCalledWith(2));
    expect(mocks.start).toHaveBeenCalledTimes(1);
  });

  it("goes where a project can be added when there is none", async () => {
    mocks.listProjects.mockResolvedValue([]);
    const { result } = renderHookWithQueries(() => useNewConversation());
    result.current.open();
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" }));
    expect(mocks.start).not.toHaveBeenCalled();
  });
});
