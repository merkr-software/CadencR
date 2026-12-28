import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, renderHook } from "@testing-library/react";
import { LAST_AUTO_GUIDE_KEY, LAST_GUIDE_KEY } from "@/lib/guides/guide-storage";
import type { GuideId } from "@/lib/guides/guide-types";
import { useGuideStore } from "@/stores/guide-store";
import { addGuideAnchor, stubGuideLayout } from "@/test/guide-anchors";
import {
  AUTO_GUIDE_QUIET_MS,
  AUTO_GUIDE_RETRY_MS,
  AUTO_GUIDE_SETTLE_MS,
  useAutoGuide,
} from "./useAutoGuide";
import { MODAL_OPEN_ATTRIBUTE } from "@/components/ui/modal-shield";

const prefs = vi.hoisted(() => ({
  enabled: true,
  seen: new Set<string>(),
  baseline: "0.0.0",
  isReady: true,
}));

vi.mock("@/lib/guides/guide-settings", () => ({ useGuidePreferences: () => prefs }));

const advance = (ms: number): void => void act(() => vi.advanceTimersByTime(ms));
const playing = () => useGuideStore.getState().playing;
const enter = (id: GuideId = "worktrees") =>
  act(() => void useGuideStore.getState().enterMoment(id));

beforeEach(() => {
  vi.useFakeTimers({ now: 10 ** 12 });
  useGuideStore.setState({ playing: null, moments: [], over: new Set() });
  stubGuideLayout();
  addGuideAnchor("worktree.mode");
  addGuideAnchor("agents.grids");
  Object.assign(prefs, { enabled: true, seen: new Set(), baseline: "0.0.0", isReady: true });
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  vi.restoreAllMocks();
  document.body.replaceChildren();
  document.body.removeAttribute(MODAL_OPEN_ATTRIBUTE);
});

describe("useAutoGuide", () => {
  it("opens the guide of the concept on screen after a moment", () => {
    renderHook(() => useAutoGuide());
    expect(vi.getTimerCount()).toBe(0);
    enter();
    advance(AUTO_GUIDE_SETTLE_MS - 1);
    expect(playing()).toBeNull();
    advance(1);
    expect(playing()).toMatchObject({ id: "worktrees", origin: "auto" });
    expect(Number(localStorage.getItem(LAST_AUTO_GUIDE_KEY))).toBe(Date.now());
  });

  it("opens each novelty of an update, even on the same day", () => {
    prefs.baseline = "0.17.3";
    localStorage.setItem(LAST_AUTO_GUIDE_KEY, "42");
    vi.setSystemTime(43);
    renderHook(() => useAutoGuide());
    enter("agents-grids");
    advance(AUTO_GUIDE_SETTLE_MS + AUTO_GUIDE_RETRY_MS);
    expect(playing()).toMatchObject({ id: "agents-grids", origin: "auto" });
    // It takes nothing from what a newcomer is still to be shown.
    expect(localStorage.getItem(LAST_AUTO_GUIDE_KEY)).toBe("42");
  });

  it("brings nothing right after a guide the user played", () => {
    localStorage.setItem(LAST_GUIDE_KEY, String(Date.now() - 1000));
    renderHook(() => useAutoGuide());
    enter();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("passes over a guide whose element is out of sight for the next one", () => {
    prefs.baseline = "0.0.5";
    renderHook(() => useAutoGuide());
    advance(AUTO_GUIDE_QUIET_MS);
    enter("mode-model");
    enter("worktrees");
    advance(AUTO_GUIDE_SETTLE_MS);
    expect(playing()).toMatchObject({ id: "worktrees" });
  });

  it("opens at most one a day to a newcomer, and runs no timer meanwhile", () => {
    localStorage.setItem(LAST_AUTO_GUIDE_KEY, String(Date.now() - 1000));
    renderHook(() => useAutoGuide());
    enter();
    expect(vi.getTimerCount()).toBe(0);
    expect(playing()).toBeNull();
  });

  it.each([
    ["guides are off", { enabled: false }],
    ["the guide was seen", { seen: new Set(["worktrees"]) }],
    ["the settings are not read", { isReady: false }],
  ])("stays closed when %s", (_name, override) => {
    Object.assign(prefs, override);
    renderHook(() => useAutoGuide());
    enter();
    advance(AUTO_GUIDE_SETTLE_MS);
    expect(playing()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits for the user to stop typing", () => {
    renderHook(() => useAutoGuide());
    fireEvent.keyDown(window, { key: "a" });
    enter();
    advance(AUTO_GUIDE_SETTLE_MS);
    expect(playing()).toBeNull();
    advance(Math.ceil(AUTO_GUIDE_QUIET_MS / AUTO_GUIDE_RETRY_MS) * AUTO_GUIDE_RETRY_MS);
    expect(playing()).not.toBeNull();
  });

  it("waits for a modal to close", () => {
    renderHook(() => useAutoGuide());
    advance(AUTO_GUIDE_QUIET_MS);
    document.body.setAttribute(MODAL_OPEN_ATTRIBUTE, "");
    enter();
    advance(AUTO_GUIDE_SETTLE_MS + AUTO_GUIDE_RETRY_MS);
    expect(playing()).toBeNull();
    document.body.removeAttribute(MODAL_OPEN_ATTRIBUTE);
    advance(AUTO_GUIDE_RETRY_MS);
    expect(playing()).not.toBeNull();
  });

  it("waits for the tab that shows the concept, and keeps the day's guide until then", () => {
    const anchor = document.querySelector<HTMLElement>('[data-guide-anchor="worktree.mode"]');
    if (!anchor) throw new Error("no anchor");
    anchor.hidden = true;
    renderHook(() => useAutoGuide());
    enter();
    advance(AUTO_GUIDE_SETTLE_MS + AUTO_GUIDE_RETRY_MS * 2);
    expect(playing()).toBeNull();
    expect(localStorage.getItem(LAST_AUTO_GUIDE_KEY)).toBeNull();
    anchor.hidden = false;
    advance(AUTO_GUIDE_RETRY_MS);
    expect(playing()).toMatchObject({ id: "worktrees" });
  });

  it("waits while offline, and keeps the day's guide until back online", () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    renderHook(() => useAutoGuide());
    enter();
    advance(AUTO_GUIDE_SETTLE_MS + AUTO_GUIDE_RETRY_MS * 2);
    expect(playing()).toBeNull();
    expect(localStorage.getItem(LAST_AUTO_GUIDE_KEY)).toBeNull();
    online.mockReturnValue(true);
    advance(AUTO_GUIDE_RETRY_MS);
    expect(playing()).toMatchObject({ id: "worktrees" });
  });

  it("does not bring back a guide whose close is not saved yet", () => {
    prefs.baseline = "0.17.3";
    renderHook(() => useAutoGuide());
    advance(AUTO_GUIDE_QUIET_MS);
    enter("agents-grids");
    advance(AUTO_GUIDE_SETTLE_MS);
    expect(playing()).not.toBeNull();
    act(() => {
      useGuideStore.getState().markOver("agents-grids");
      useGuideStore.getState().close();
    });
    advance(AUTO_GUIDE_SETTLE_MS + AUTO_GUIDE_RETRY_MS);
    expect(playing()).toBeNull();
  });

  it("drops a concept that left before it could open", () => {
    renderHook(() => useAutoGuide());
    let leave = () => {};
    act(() => {
      leave = useGuideStore.getState().enterMoment("worktrees");
    });
    act(() => leave());
    advance(AUTO_GUIDE_SETTLE_MS);
    expect(playing()).toBeNull();
  });
});
