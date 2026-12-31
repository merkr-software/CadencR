import type { ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useMutation } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockApiFeature } from "@/test-fixtures";
import { useFeatureRowMutations } from "./useFeatureRowMutations";

const mocks = vi.hoisted(() => ({
  deleteRequest: vi.fn<(variables: { id: number }) => Promise<unknown>>(),
  navigate: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  // The real mutation lifecycle over a controlled request.
  useDeleteFeature: ({ mutation }: { mutation: object }) =>
    useMutation({ ...mutation, mutationFn: mocks.deleteRequest }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@/lib/toast", () => ({ toast: { error: mocks.toastError } }));

const activeFeatures = [11, 12, 13].map((id) => createMockApiFeature({ id }));

function renderMutations() {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(
    () => useFeatureRowMutations({ activeFeatureId: 12, activeFeatures, projectId: 1 }),
    { wrapper },
  ).result;
}

describe("useFeatureRowMutations deleteFeature", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reports the deletion after leaving the open conversation", async () => {
    const request = Promise.withResolvers<unknown>();
    mocks.deleteRequest.mockReturnValue(request.promise);
    const onDeleted = vi.fn();
    const result = renderMutations();

    act(() => result.current.deleteFeature(12, onDeleted));
    expect(onDeleted).not.toHaveBeenCalled();
    await act(async () => request.resolve({}));

    await vi.waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
    expect(mocks.navigate).toHaveBeenCalledBefore(onDeleted);
  });

  it("does not report a deletion that failed", async () => {
    mocks.deleteRequest.mockRejectedValue(new Error("busy"));
    const onDeleted = vi.fn();
    const result = renderMutations();

    act(() => result.current.deleteFeature(12, onDeleted));

    await vi.waitFor(() => expect(mocks.toastError).toHaveBeenCalledTimes(1));
    expect(onDeleted).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("leaves the open conversation when a second deletion overlaps", async () => {
    const first = Promise.withResolvers<unknown>();
    mocks.deleteRequest.mockReturnValueOnce(first.promise).mockResolvedValueOnce({});
    const [onFirst, onSecond] = [vi.fn(), vi.fn()];
    const result = renderMutations();

    act(() => result.current.deleteFeature(12, onFirst));
    act(() => result.current.deleteFeature(13, onSecond));
    await vi.waitFor(() => expect(onSecond).toHaveBeenCalledTimes(1));
    await act(async () => first.resolve({}));

    await vi.waitFor(() => expect(onFirst).toHaveBeenCalledTimes(1));
    expect(mocks.navigate).toHaveBeenCalledBefore(onFirst);
  });
});
