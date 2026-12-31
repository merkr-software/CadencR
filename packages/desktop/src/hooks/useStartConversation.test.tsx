import { act, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getGetFeatureQueryKey } from "@/api/generated";
import { renderHookWithQueries } from "@/test-fixtures/render-with-queries";
import { createTestQueryClient } from "@/test-utils";
import { useStartConversation } from "./useStartConversation";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  navigateToConversation: vi.fn(),
  createFeature: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@/lib/api-errors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-errors")>()),
  toastError: mocks.toastError,
}));
vi.mock("@/lib/conversation-route", () => ({
  navigateToConversation: mocks.navigateToConversation,
}));
vi.mock("@/api/generated", async (importOriginal) => {
  const api = await importOriginal<typeof import("@/api/generated")>();
  return {
    ...api,
    createFeature: mocks.createFeature,
    getGetFeatureQueryOptions: (id: number) => ({
      queryKey: api.getGetFeatureQueryKey(id),
      queryFn: async () => ({ id, project_id: 3, status: "provisional" }),
    }),
  };
});

function start(onStarted?: (id: number) => void) {
  const queryClient = createTestQueryClient();
  const known: unknown[] = [];
  mocks.navigateToConversation.mockImplementation((_navigate, _project, id: number) =>
    known.push(queryClient.getQueryData(getGetFeatureQueryKey(id))),
  );
  const { result } = renderHookWithQueries(() => useStartConversation({ onStarted }), {
    queryClient,
  });
  act(() => result.current.start(3));
  return known;
}

describe("useStartConversation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createFeature.mockResolvedValue({ id: 41 });
  });

  it("creates a conversation that proposes the project, then opens it", async () => {
    const onStarted = vi.fn();
    const known = start(onStarted);
    // The project's path comes from the projects cache; the feature was just created.
    await waitFor(() =>
      expect(mocks.navigateToConversation).toHaveBeenCalledWith(mocks.navigate, 3, 41, {
        featureKnown: true,
      }),
    );
    expect(mocks.createFeature).toHaveBeenCalledWith({
      project_id: 3,
      type: "ws-session",
      provisional: true,
    });
    // Its screen knows from its first frame that the project can still change.
    expect(known).toMatchObject([{ status: "provisional" }]);
    expect(onStarted).toHaveBeenCalledExactlyOnceWith(41);
  });

  it("reports a failure, and opens nothing", async () => {
    const error = new Error("nope");
    mocks.createFeature.mockRejectedValue(error);
    const onStarted = vi.fn();
    start(onStarted);
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(error, "Failed to create conversation", {
        projectId: 3,
      }),
    );
    expect(onStarted).not.toHaveBeenCalled();
    expect(mocks.navigateToConversation).not.toHaveBeenCalled();
  });
});
