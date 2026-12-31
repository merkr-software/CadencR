import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getGetFeatureQueryKey,
  getListFeatureDraftsQueryKey,
  type FeatureStatus,
} from "@/api/generated";
import { createTestQueryClient } from "@/test-utils";
import { renderHookWithQueries } from "@/test-fixtures/render-with-queries";
import { useConversationStage, useStartedFeatureId } from "./useProvisionalConversation";

const mocks = vi.hoisted(() => ({ listed: undefined as object | undefined }));
vi.mock("@/stores/session-status-handlers", () => ({ lookupFeature: () => mocks.listed }));
vi.mock("@/api/generated", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/api/generated")>();
  const { useQuery } = await import("@tanstack/react-query");
  return {
    ...original,
    // Never answers: what is known comes from the cache.
    useGetFeature: (id: number, options: { query: object }) =>
      useQuery({
        queryKey: original.getGetFeatureQueryKey(id),
        queryFn: () => new Promise(() => {}),
        ...options.query,
      }),
  };
});

function stage(seed: { status?: FeatureStatus; inDrafts?: boolean }) {
  const queryClient = createTestQueryClient();
  queryClient.setDefaultOptions({ queries: { staleTime: Infinity } });
  if (seed.status) queryClient.setQueryData(getGetFeatureQueryKey(5), { id: 5, ...seed });
  if (seed.inDrafts) queryClient.setQueryData(getListFeatureDraftsQueryKey(), [{ id: 5 }]);
  return renderHookWithQueries(
    () => ({ stage: useConversationStage(5), started: useStartedFeatureId(5) }),
    { queryClient },
  ).result.current;
}

beforeEach(() => {
  mocks.listed = undefined;
});

describe("useConversationStage", () => {
  it("follows the conversation's own record", () => {
    expect(stage({ status: "provisional" })).toEqual({ stage: "provisional", started: null });
    expect(stage({ status: "active" })).toEqual({ stage: "started", started: 5 });
    expect(stage({ status: "archived" }).stage).toBe("started");
  });

  it("is known from the lists while the record is read", () => {
    expect(stage({}).stage).toBe("unknown");
    expect(stage({ inDrafts: true }).stage).toBe("provisional");
    mocks.listed = { id: 5 };
    expect(stage({}).stage).toBe("started");
  });
});
