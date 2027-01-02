import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { HOME_SECTION_IDS } from "@/lib/home/home-sections";
import { useConnectionStatusStore } from "@/stores/connection-status-store";
import { useGitStatusStore } from "@/stores/useGitStatusStore";
import { usePrStatusStore } from "@/stores/usePrStatusStore";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { createSessionEntry } from "@/stores/ws-session-types";
import { server } from "@/test/msw-server";
import { gitStatus } from "@/test-fixtures/git-status";
import { prSnapshot } from "@/test-fixtures/pr-status-snapshot";
import { renderHookWithQueries } from "@/test-fixtures/render-with-queries";
import { act, waitFor } from "@/test-utils";
import type { HomeConversation } from "./home-conversation";
import { useHomePresence } from "./useHomePresence";

const SHOWN = new Set(HOME_SECTION_IDS);
const CONVERSATION: HomeConversation = {
  featureId: 1,
  layoutFeatureId: 1,
  projectId: 2,
  sessionKey: "ws-feature-1",
  hasGit: true,
  providers: undefined,
  state: "idle",
  active: true,
};

const present = () => renderHookWithQueries(() => useHomePresence(CONVERSATION, SHOWN)).result;

function answerEmpty(): void {
  server.use(
    http.get("*/api/features/1/subagents", () => HttpResponse.json([])),
    http.get("*/api/features/1/objects", () => HttpResponse.json({ objects: [], answers: [] })),
    http.get("*/api/features/ports", () => HttpResponse.json([])),
    http.get("*/api/features/resources", () => HttpResponse.json([])),
    http.get("*/api/plugin-indicators", () => HttpResponse.json({ plugins: [], shown: [] })),
    http.get("*/api/schedules", () => HttpResponse.json([])),
  );
}

beforeEach(() => {
  useConnectionStatusStore.setState({ status: "connected", lastConnectedAt: null, sources: {} });
  usePrStatusStore.setState(usePrStatusStore.getInitialState());
  useGitStatusStore.setState(useGitStatusStore.getInitialState());
  useWsSessionStore.setState({ sessions: {} });
});

describe("useHomePresence", () => {
  it("calls a section empty only once it was read", async () => {
    answerEmpty();
    const presence = present();
    const read = ["tasks", "agents", "objects", "resources", "ports", "plugins", "schedules"];
    const known = () => read.filter((id) => presence.current[id as "tasks"] !== undefined);
    expect(known()).toEqual([]);

    await waitFor(() => expect(known()).toEqual(read.filter((id) => id !== "tasks")));
    act(() =>
      useWsSessionStore.setState({
        sessions: { "ws-feature-1": { ...createSessionEntry(), persistedLoaded: true } },
      }),
    );
    expect(read.map((id) => presence.current[id as "tasks"])).toEqual(read.map(() => false));
  });

  it("shows the sections that have an error to say, and names no tasks after one", async () => {
    answerEmpty();
    const down = () => HttpResponse.json({ error: "down" }, { status: 500 });
    server.use(http.get("*/api/schedules", down), http.get("*/api/features/resources", down));
    useWsSessionStore.setState({
      sessions: {
        "ws-feature-1": {
          ...createSessionEntry(),
          persistedLoaded: true,
          historyLoadFailure: { message: "down", retrying: false },
        },
      },
    });
    const presence = present();
    await waitFor(() =>
      expect(presence.current).toMatchObject({ schedules: true, resources: true, ports: false }),
    );
    expect(presence.current.tasks).toBeUndefined();
  });

  it("has no changes to speak of once the repository is gone", () => {
    answerEmpty();
    useGitStatusStore.getState().setStatus(gitStatus());
    const presence = present();
    expect(presence.current.changes).toBe(true);

    act(() =>
      useGitStatusStore
        .getState()
        .setStatus(gitStatus({ computed_at: 2, current_branch: "", ahead_of_target: 0 })),
    );
    expect(presence.current.changes).toBe(false);
  });

  it("proposes a pull request only once the forge said there is none", () => {
    answerEmpty();
    useGitStatusStore.getState().setStatus(gitStatus({ ahead_of_target: 3 }));
    const presence = present();
    expect(presence.current["pull-requests"]).toBeUndefined();

    act(() => usePrStatusStore.setState({ byFeature: { 1: prSnapshot({ pr: null }) } }));
    expect(presence.current["pull-requests"]).toBe(true);

    act(() => useGitStatusStore.getState().setStatus(gitStatus({ ahead_of_target: 0 })));
    expect(presence.current["pull-requests"]).toBe(false);
  });
});
