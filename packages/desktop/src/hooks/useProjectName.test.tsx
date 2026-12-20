import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, expect, it } from "vitest";
import { getListProjectsQueryKey } from "@/api/generated";
import { createTestQueryClient } from "@/test-utils";
import { rejectApiRequests } from "@/test/reject-api-requests";
import { useProjectName } from "./useProjectColor";

beforeEach(rejectApiRequests);

it("reads the name from the app's project list, without a request of its own", async () => {
  const queryClient = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const { result, rerender } = renderHook(({ id }) => useProjectName(id), {
    wrapper,
    initialProps: { id: 2 as number | undefined },
  });
  expect(result.current).toBeUndefined();
  act(() => {
    queryClient.setQueryData(getListProjectsQueryKey(), [
      { id: 1, name: "api" },
      { id: 2, name: "web" },
    ]);
  });
  await waitFor(() => expect(result.current).toBe("web"));
  rerender({ id: undefined });
  expect(result.current).toBeUndefined();
});
