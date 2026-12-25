import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createTestQueryClient, renderHook } from "@/test-utils";
import type { FeatureAgentStateResponse } from "@/api/generated";
import { agentImageKey, knownImageSize } from "@/components/markdown-image-size";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { remoteSessionId } from "@/stores/ws-session-targets";
import { createSessionEntry, type SessionEntry } from "@/stores/ws-session-types";
import { usePersistedSessionLoader } from "./usePersistedSessionLoader";

const mocks = vi.hoisted(() => ({
  owed: new Set<string>(),
  refresh: vi.fn(),
  history: undefined as FeatureAgentStateResponse | undefined,
}));

vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useGetFeatureAgentState: () => ({ data: mocks.history, isError: false, isFetching: false }),
}));

vi.mock("@/lib/conversation-preload", () => ({
  CONVERSATION_SNAPSHOT_PARAMS: { limit: 40 },
  takeSnapshotHydration: (sessionId: string) => mocks.owed.delete(sessionId),
}));

const SESSION_ID = "ws-feature-5";

/** A session hydrated from a snapshot: history settled, socket not bound yet. */
function hydrated(patch: Partial<SessionEntry> = {}): SessionEntry {
  return { ...createSessionEntry(), persistedLoaded: true, ...patch };
}

function renderLoader(strict = false) {
  const client = createTestQueryClient();
  return renderHook(
    ({ session }: { session: SessionEntry }) =>
      usePersistedSessionLoader(session, SESSION_ID, 5, undefined),
    {
      initialProps: { session: hydrated() },
      reactStrictMode: strict,
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
}

describe("catch-up of a conversation opened from a preloaded snapshot", () => {
  beforeEach(() => {
    mocks.owed.clear();
    mocks.owed.add(SESSION_ID);
    mocks.refresh.mockReset();
    mocks.refresh.mockResolvedValue(undefined);
    useWsSessionStore.setState({ refreshSessionMessages: mocks.refresh });
  });

  afterEach(() => useWsSessionStore.setState({ sessions: {} }));

  it("waits for the session to be bound, then runs once", () => {
    const view = renderLoader();
    expect(mocks.refresh).not.toHaveBeenCalled();

    view.rerender({ session: hydrated({ serverSessionId: "server-1" }) });
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.refresh).toHaveBeenCalledWith(SESSION_ID);

    // A rebinding later is the stream's own business.
    view.rerender({ session: hydrated({ serverSessionId: "server-2" }) });
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("runs once under StrictMode's double effects", () => {
    const view = renderLoader(true);

    view.rerender({ session: hydrated({ serverSessionId: "server-1" }) });

    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("does not run for a session that owes none", () => {
    mocks.owed.clear();
    const view = renderLoader();

    view.rerender({ session: hydrated({ serverSessionId: "server-1" }) });

    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});

describe("the image sizes a history comes with", () => {
  afterEach(() => {
    mocks.history = undefined;
    useWsSessionStore.setState({ sessions: {} });
  });

  it.each([
    ["this machine", "ws-feature-61", 61, { width: 1206, height: 2622 }],
    // The same feature id names another conversation here.
    ["another machine, not", remoteSessionId("node-a", 62), 62, undefined],
  ])("are remembered for a conversation of %s", (_name, sessionId, featureId, expected) => {
    mocks.history = {
      sessions: [],
      imageSizes: [{ src: "shot.png", width: 1206, height: 2622 }],
    };
    const session = createSessionEntry();
    useWsSessionStore.setState({ sessions: { [sessionId]: session } });
    renderHook(() => usePersistedSessionLoader(session, sessionId, featureId, undefined));
    expect(knownImageSize(agentImageKey(featureId, "shot.png"))).toEqual(expected);
  });
});
