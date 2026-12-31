import { beforeEach, expect, it, vi } from "vitest";
import { getGetFeatureQueryKey, getListProjectsQueryKey } from "@/api/generated";
import { renderHookWithQueries } from "@/test-fixtures/render-with-queries";
import { createTestQueryClient, waitFor } from "@/test-utils";
import { useFollowProject } from "./useFollowProject";

const go = vi.hoisted(() => vi.fn());
const readSettings = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/lib/conversation-route", () => ({ navigateToConversation: go }));
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  getGetProjectSettingsQueryOptions: (id: number) => ({
    queryKey: ["settings", id],
    queryFn: readSettings,
    retry: false,
  }),
}));

function recordedIn(projectId: number) {
  const client = createTestQueryClient();
  client.setQueryDefaults([], { staleTime: Infinity });
  client.setQueryData(getGetFeatureQueryKey(5), { id: 5, project_id: projectId });
  client.setQueryData(getListProjectsQueryKey(), [{ id: 1 }, { id: 2 }]);
  return client;
}

beforeEach(() => {
  vi.clearAllMocks();
  readSettings.mockResolvedValue([]);
});

it("moves the address to the project the conversation is now in, in place", async () => {
  renderHookWithQueries(() => useFollowProject(1, 5), { queryClient: recordedIn(2) });
  await waitFor(() =>
    expect(go).toHaveBeenCalledWith(expect.anything(), 2, 5, { featureKnown: true, replace: true }),
  );
});

it("follows a change already made even when the new project could not be read ahead", async () => {
  readSettings.mockRejectedValue(new Error("offline"));
  renderHookWithQueries(() => useFollowProject(1, 5), { queryClient: recordedIn(2) });
  await waitFor(() => expect(go).toHaveBeenCalledOnce());
});

it("leaves an address that is right alone", async () => {
  renderHookWithQueries(() => useFollowProject(1, 5), { queryClient: recordedIn(1) });
  await Promise.resolve();
  expect(go).not.toHaveBeenCalled();
});
