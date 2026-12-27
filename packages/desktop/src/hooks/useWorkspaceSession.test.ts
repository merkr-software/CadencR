// @vitest-environment happy-dom
import { createElement, type ReactNode } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  WorkspaceActivityProvider,
  createWorkspaceActivity,
  type WorkspaceActivityController,
} from "@/components/workspace-pool/workspace-activity";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { createSessionEntry, type SessionEntry } from "@/stores/ws-session-types";
import type { AgentBlockData } from "@/types/agent-block";
import {
  BACKGROUND_SESSION_SAMPLE_MS,
  createSessionSource,
  useWorkspaceSessionSelector,
} from "./useWorkspaceSession";
import { selectControlState } from "./ws-session-snapshot";

const SESSION_ID = "ws-feature-1";

/** The whole entry, so that every sample of it renders. */
const selectEntry = (entry: SessionEntry | undefined) => ({ entry });

/** A new entry object, as every stream delta produces. */
function touchSession(): void {
  useWsSessionStore.setState((state) => ({
    sessions: { ...state.sessions, [SESSION_ID]: { ...createSessionEntry() } },
  }));
}

describe("createSessionSource", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useWsSessionStore.setState({ sessions: {} });
    touchSession();
  });

  afterEach(() => vi.useRealTimers());

  it("follows the store while the workspace is on screen", () => {
    const source = createSessionSource(createWorkspaceActivity(true), SESSION_ID);
    const listener = vi.fn();
    const unsubscribe = source.subscribe(listener);

    touchSession();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(source.getSnapshot()).toBe(useWsSessionStore.getState().sessions[SESSION_ID]);
    unsubscribe();
  });

  it("holds the entry of a hidden workspace between two samples", () => {
    const activity = createWorkspaceActivity(true);
    const source = createSessionSource(activity, SESSION_ID);
    const listener = vi.fn();
    const unsubscribe = source.subscribe(listener);
    const whenHidden = source.getSnapshot();
    activity.set(false);
    listener.mockClear();

    touchSession();
    touchSession();

    expect(listener).not.toHaveBeenCalled();
    expect(source.getSnapshot()).toBe(whenHidden);

    vi.advanceTimersByTime(BACKGROUND_SESSION_SAMPLE_MS);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(source.getSnapshot()).toBe(useWsSessionStore.getState().sessions[SESSION_ID]);
    unsubscribe();
  });

  it("does not notify for a hidden session that did not change", () => {
    const activity = createWorkspaceActivity(false);
    const source = createSessionSource(activity, SESSION_ID);
    const listener = vi.fn();
    const unsubscribe = source.subscribe(listener);

    vi.advanceTimersByTime(BACKGROUND_SESSION_SAMPLE_MS * 3);

    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("keeps no timer running for a hidden session that does not change", () => {
    const activity = createWorkspaceActivity(true);
    const source = createSessionSource(activity, SESSION_ID);
    const unsubscribe = source.subscribe(() => {});
    activity.set(false);

    expect(vi.getTimerCount()).toBe(0);
    useWsSessionStore.setState((state) => ({
      sessions: { ...state.sessions, other: createSessionEntry() },
    }));
    expect(vi.getTimerCount()).toBe(0);

    touchSession();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(BACKGROUND_SESSION_SAMPLE_MS);
    expect(vi.getTimerCount()).toBe(0);
    unsubscribe();
  });

  it("samples a change that landed right before the workspace was hidden", () => {
    const activity = createWorkspaceActivity(true);
    const source = createSessionSource(activity, SESSION_ID);
    const listener = vi.fn();
    const unsubscribe = source.subscribe(listener);
    const read = source.getSnapshot();
    // The store moves on, and the workspace is hidden before React reads it.
    useWsSessionStore.setState((state) => ({
      sessions: { ...state.sessions, [SESSION_ID]: { ...createSessionEntry() } },
    }));
    activity.set(false);
    listener.mockClear();
    expect(source.getSnapshot()).toBe(read);

    vi.advanceTimersByTime(BACKGROUND_SESSION_SAMPLE_MS);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(source.getSnapshot()).toBe(useWsSessionStore.getState().sessions[SESSION_ID]);
    unsubscribe();
  });

  it("reads the live entry again the moment the workspace is shown", () => {
    const activity = createWorkspaceActivity(false);
    const source = createSessionSource(activity, SESSION_ID);
    const unsubscribe = source.subscribe(() => {});
    const whenHidden = source.getSnapshot();
    touchSession();
    expect(source.getSnapshot()).toBe(whenHidden);

    activity.set(true);

    expect(source.getSnapshot()).toBe(useWsSessionStore.getState().sessions[SESSION_ID]);
    unsubscribe();
  });

  it("stops sampling once unsubscribed", () => {
    const source = createSessionSource(createWorkspaceActivity(false), SESSION_ID);
    const listener = vi.fn();
    source.subscribe(listener)();

    touchSession();
    vi.advanceTimersByTime(BACKGROUND_SESSION_SAMPLE_MS * 2);

    expect(listener).not.toHaveBeenCalled();
  });
});

describe("useWorkspaceSessionSelector on the shared sampler", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useWsSessionStore.setState({ sessions: {} });
    touchSession();
  });

  afterEach(() => vi.useRealTimers());

  /** Two consumers of one session in one component, as the workspace block has. */
  function renderTwoConsumers(activity: WorkspaceActivityController) {
    const seen: Array<[SessionEntry | undefined, SessionEntry | undefined]> = [];
    function Workspace() {
      const first = useWorkspaceSessionSelector(SESSION_ID, selectEntry);
      const second = useWorkspaceSessionSelector(SESSION_ID, selectEntry);
      seen.push([first.entry, second.entry]);
      return null;
    }
    const wrap = (children: ReactNode) =>
      createElement(WorkspaceActivityProvider, { value: activity }, children);
    const view = render(wrap(createElement(Workspace)));
    return { seen, view };
  }

  it("samples a hidden session once for all its consumers, and renders them together", () => {
    const { seen } = renderTwoConsumers(createWorkspaceActivity(false));
    seen.length = 0;

    touchSession();
    expect(vi.getTimerCount()).toBe(1);
    act(() => void vi.advanceTimersByTime(BACKGROUND_SESSION_SAMPLE_MS));

    const latest = useWsSessionStore.getState().sessions[SESSION_ID];
    expect(seen).toEqual([[latest, latest]]);
  });

  it("stops sampling once its last consumer is gone", () => {
    const { view } = renderTwoConsumers(createWorkspaceActivity(false));
    touchSession();
    expect(vi.getTimerCount()).toBe(1);

    view.unmount();

    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("useWorkspaceSessionSelector", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useWsSessionStore.setState({ sessions: { [SESSION_ID]: createSessionEntry() } });
  });

  afterEach(() => vi.useRealTimers());

  function patchSession(patch: Partial<SessionEntry>): void {
    useWsSessionStore.setState((state) => ({
      sessions: { ...state.sessions, [SESSION_ID]: { ...state.sessions[SESSION_ID], ...patch } },
    }));
  }

  /** A streamed token: new block objects, as the store's delta mutations produce. */
  function streamDelta(text: string): void {
    const block = { id: "assistant-1", type: "text", content: text } as AgentBlockData;
    patchSession({ blocks: [block], rootBlocks: [block] });
  }

  function renderControls(activity: WorkspaceActivityController) {
    const seen: Array<ReturnType<typeof selectControlState>> = [];
    function Controls() {
      seen.push(useWorkspaceSessionSelector(SESSION_ID, selectControlState));
      return null;
    }
    render(createElement(WorkspaceActivityProvider, { value: activity }, createElement(Controls)));
    return seen;
  }

  it("renders nothing for a hidden transcript-only sample, nor when shown again", () => {
    streamDelta("Hel");
    const activity = createWorkspaceActivity(true);
    const seen = renderControls(activity);
    act(() => activity.set(false));
    const rendersWhenHidden = seen.length;

    streamDelta("Hello");
    act(() => void vi.advanceTimersByTime(BACKGROUND_SESSION_SAMPLE_MS));
    streamDelta("Hello, wor");
    act(() => activity.set(true));

    expect(seen).toHaveLength(rendersWhenHidden);
  });

  it("shows a control changed while hidden at the next sample", () => {
    const activity = createWorkspaceActivity(true);
    const seen = renderControls(activity);
    act(() => activity.set(false));

    patchSession({ isConnected: true });
    expect(seen.at(-1)?.isConnected).toBe(false);
    act(() => void vi.advanceTimersByTime(BACKGROUND_SESSION_SAMPLE_MS));

    expect(seen.at(-1)?.isConnected).toBe(true);
  });

  it("answers with the selector it is given now", () => {
    const connected = (entry: SessionEntry | undefined) => ({ value: entry?.isConnected });
    const loaded = (entry: SessionEntry | undefined) => ({ value: entry?.persistedLoaded });
    patchSession({ isConnected: true, persistedLoaded: false });
    const seen: Array<{ value: boolean | undefined }> = [];
    function Probe({ select }: { select: typeof connected }) {
      seen.push(useWorkspaceSessionSelector(SESSION_ID, select));
      return null;
    }
    const wrap = (select: typeof connected) =>
      createElement(
        WorkspaceActivityProvider,
        { value: createWorkspaceActivity(true) },
        createElement(Probe, { select }),
      );
    const view = render(wrap(connected));
    expect(seen.at(-1)?.value).toBe(true);

    view.rerender(wrap(loaded));

    expect(seen.at(-1)?.value).toBe(false);
  });
});
