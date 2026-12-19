import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_MACHINE_REGISTRY, useMachineRegistryStore } from "@/stores/machine-registry-store";

const mocks = vi.hoisted(() => ({ placeTask: vi.fn() }));
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  placeTask: mocks.placeTask,
}));

const { usePlacement } = await import("./usePlacement");

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  mocks.placeTask.mockReset();
  useMachineRegistryStore.setState(INITIAL_MACHINE_REGISTRY);
});

describe("usePlacement", () => {
  it("asks again when the provider changes, and not while disabled", async () => {
    mocks.placeTask.mockImplementation(async ({ provider_id }: { provider_id: string }) => ({
      chosen: { node_id: provider_id, name: provider_id },
      pinned_node_id: null,
      ranked: [],
    }));
    const { result, rerender } = renderHook(
      ({ provider, enabled }) => usePlacement(3, provider, enabled),
      { wrapper, initialProps: { provider: "claude_code", enabled: false } },
    );
    expect(result.current).toEqual({ status: "idle" });
    expect(mocks.placeTask).not.toHaveBeenCalled();
    rerender({ provider: "claude_code", enabled: true });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    rerender({ provider: "codex", enabled: true });
    await waitFor(() =>
      expect(result.current).toMatchObject({ answer: { chosen: { node_id: "codex" } } }),
    );
    expect(mocks.placeTask).toHaveBeenCalledTimes(2);
  });

  it("reports a failed ask with a retry", async () => {
    mocks.placeTask.mockRejectedValue(new Error("down"));
    const { result } = renderHook(() => usePlacement(3, "x", true), { wrapper });
    await waitFor(() => expect(result.current.status).toBe("error"));
  });
});
