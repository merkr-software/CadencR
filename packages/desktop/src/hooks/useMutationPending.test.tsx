import { act, renderHook, waitFor } from "@testing-library/react";
import {
  MutationObserver,
  QueryClient,
  QueryClientProvider,
  type MutationObserverOptions,
} from "@tanstack/react-query";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { useMutationPending } from "./query-activity";

const PIN_KEY = ["pin"];
const pinFilters = { mutationKey: PIN_KEY };

function setup() {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  let renders = 0;
  const hook = renderHook(
    () => {
      renders += 1;
      return useMutationPending(pinFilters);
    },
    { wrapper },
  );
  return { client, hook, renders: () => renders };
}

/** A mutation that stays pending until `settle` runs. */
function deferredMutation(client: QueryClient, mutationKey: readonly string[]) {
  let settle: (failed?: boolean) => void = () => undefined;
  const options: MutationObserverOptions<void, Error, void> = {
    mutationKey,
    mutationFn: () =>
      new Promise<void>((resolve, reject) => {
        settle = (failed) => (failed ? reject(new Error("refused")) : resolve());
      }),
  };
  const observer = new MutationObserver<void, Error, void>(client, options);
  return { observer, options, settle: (failed?: boolean) => settle(failed) };
}

describe("useMutationPending", () => {
  it.each([false, true])(
    "follows a matching mutation until it settles (failed: %s)",
    async (failed) => {
      const { client, hook } = setup();
      const pin = deferredMutation(client, PIN_KEY);
      const other = deferredMutation(client, ["rename"]);
      expect(hook.result.current).toBe(false);

      let done: Promise<unknown> = Promise.resolve();
      await act(async () => {
        done = pin.observer.mutate().catch(() => undefined);
        void other.observer.mutate();
      });
      // TanStack delivers cache events in a later task.
      await waitFor(() => expect(hook.result.current).toBe(true));

      await act(async () => {
        pin.settle(failed);
        await done;
      });
      await waitFor(() => expect(hook.result.current).toBe(false));
    },
  );

  // The cost this hook exists for: every render of a component with an inline
  // `useMutation` emits that event, hundreds of times while a conversation opens.
  it("does not read the cache again when an observer only changes its options", async () => {
    const { client, hook, renders } = setup();
    const pin = deferredMutation(client, PIN_KEY);
    await act(async () => {
      void pin.observer.mutate();
    });
    await waitFor(() => expect(hook.result.current).toBe(true));
    const rendersBefore = renders();
    const find = vi.spyOn(client.getMutationCache(), "find");
    const events: string[] = [];
    client.getMutationCache().subscribe((event) => events.push(event.type));

    await act(async () => {
      for (let index = 0; index < 5; index += 1) {
        pin.observer.setOptions({ ...pin.options, meta: { index } });
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(events).toContain("observerOptionsUpdated");
    expect(find).not.toHaveBeenCalled();
    expect(renders()).toBe(rendersBefore);
  });
});
