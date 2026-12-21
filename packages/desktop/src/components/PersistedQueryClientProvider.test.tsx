import { StrictMode } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, useQuery } from "@tanstack/react-query";
import {
  persistQueryClientSave,
  type PersistedClient,
  type Persister,
} from "@tanstack/react-query-persist-client";
import { describe, expect, it, vi } from "vitest";
import { PersistedQueryClientProvider } from "./PersistedQueryClientProvider";

const KEY = ["/api/projects"];
const DAY_MS = 86_400_000;

function memoryPersister(saved?: PersistedClient) {
  let state = saved;
  const persister = {
    persistClient: vi.fn((next: PersistedClient) => {
      state = next;
    }),
    restoreClient: vi.fn(async () => state),
    removeClient: vi.fn(() => {
      state = undefined;
    }),
  } satisfies Persister;
  return persister;
}

async function savedState(data: string): Promise<PersistedClient> {
  const client = new QueryClient();
  client.setQueryData(KEY, data);
  const persister = memoryPersister();
  await persistQueryClientSave({ queryClient: client, persister });
  const state = await persister.restoreClient();
  if (!state) throw new Error("nothing was saved");
  return state;
}

function Projects({ queryFn }: { queryFn: () => Promise<string> }) {
  const { data } = useQuery({ queryKey: KEY, queryFn, staleTime: Infinity });
  return <p>{data ?? "loading"}</p>;
}

describe("PersistedQueryClientProvider", () => {
  it("restores the saved cache once, before any query runs", async () => {
    const persister = memoryPersister(await savedState("saved"));
    const onRestored = vi.fn(async () => undefined);
    const queryFn = vi.fn(async () => "fetched");
    render(
      <StrictMode>
        <PersistedQueryClientProvider
          client={new QueryClient()}
          persister={persister}
          maxAge={DAY_MS}
          onRestored={onRestored}
        >
          <Projects queryFn={queryFn} />
        </PersistedQueryClientProvider>
      </StrictMode>,
    );
    expect(await screen.findByText("saved")).toBeInTheDocument();
    await waitFor(() => expect(onRestored).toHaveBeenCalledTimes(1));
    expect(persister.restoreClient).toHaveBeenCalledTimes(1);
    expect(queryFn).not.toHaveBeenCalled();
  });

  it("fetches and saves when nothing was saved", async () => {
    const persister = memoryPersister();
    render(
      <PersistedQueryClientProvider
        client={new QueryClient()}
        persister={persister}
        maxAge={DAY_MS}
        onRestored={async () => undefined}
      >
        <Projects queryFn={async () => "fetched"} />
      </PersistedQueryClientProvider>,
    );
    expect(await screen.findByText("fetched")).toBeInTheDocument();
    await waitFor(() => expect(persister.persistClient).toHaveBeenCalled(), { timeout: 4_000 });
  });
});
