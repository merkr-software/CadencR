import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useGuideStore } from "@/stores/guide-store";
import { LAST_GUIDE_KEY } from "@/lib/guides/guide-storage";
import type { GuideId, GuideOrigin } from "@/lib/guides/guide-types";
import { addGuideAnchor, stubGuideLayout } from "@/test/guide-anchors";
import { GuideHost } from "./GuideHost";
import { MODAL_OPEN_ATTRIBUTE } from "@/components/ui/modal-shield";
import { ANCHOR_LOST_MS, ANCHOR_NEXT_MS, ANCHOR_SEARCH_MS } from "./useGuideTarget";

const mocks = vi.hoisted(() => ({
  isMobile: false,
  markSeen: vi.fn(),
  setEnabled: vi.fn(async (_next: boolean) => true),
  toast: vi.fn(),
  openSettings: vi.fn(async (_section: string) => {}),
  open: vi.fn(),
  seen: new Set<string>(),
  suppress: vi.fn(),
}));

vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => mocks.isMobile }));
vi.mock("@/lib/settings-navigation", () => ({ openSettingsSection: mocks.openSettings }));
vi.mock("./useOpenGuide", () => ({
  useOpenGuide: () => ({ open: mocks.open, isPending: false }),
}));
vi.mock("@/lib/toast", () => ({ toast: mocks.toast }));
vi.mock("@/lib/browser-suppression", () => ({ useSuppressBrowserView: mocks.suppress }));
vi.mock("@/lib/guides/guide-settings", () => ({
  useGuidePreferences: () => ({
    enabled: true,
    setEnabled: mocks.setEnabled,
    isSaving: false,
    seen: mocks.seen,
    markSeen: mocks.markSeen,
    baseline: "0.0.0",
    isReady: true,
    hasFailed: false,
  }),
}));
vi.mock("./illustrations/GuideIllustration", () => ({ GuideIllustration: () => null }));

const advance = (ms: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

async function play(origin: GuideOrigin, id: GuideId = "worktrees", tour?: readonly GuideId[]) {
  act(() => useGuideStore.getState().play(id, origin, tour));
  // The player's chunk, then the first look for its anchor.
  await act(async () => {
    await import("./GuidePlayer");
  });
  await advance(200);
}

const card = (): HTMLElement | null => screen.queryByRole("dialog");
const button = (name: string): HTMLElement => screen.getByRole("button", { name });

/** The app's own Escape, as its hotkeys receive it. */
const appEscape = vi.fn((event: KeyboardEvent) => event.defaultPrevented);

beforeEach(() => {
  vi.useFakeTimers();
  stubGuideLayout();
  mocks.isMobile = false;
  mocks.seen = new Set();
  useGuideStore.setState({ playing: null, moments: [], over: new Set() });
  window.addEventListener("keydown", appEscape);
});

afterEach(() => {
  window.removeEventListener("keydown", appEscape);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  document.body.removeAttribute(MODAL_OPEN_ATTRIBUTE);
});

/** Testing Library unmounts the host; anchors added by hand are removed here. */
const anchors: HTMLElement[] = [];
const anchor = (...args: Parameters<typeof addGuideAnchor>): HTMLElement => {
  const element = addGuideAnchor(...args);
  anchors.push(element);
  return element;
};
afterEach(() => anchors.splice(0).forEach((element) => element.remove()));

describe("GuideHost", () => {
  it("renders nothing while no guide plays, and nothing on a phone", async () => {
    const { container } = render(<GuideHost />);
    expect(container).toBeEmptyDOMElement();

    mocks.isMobile = true;
    anchor("worktree.mode");
    await play("user");
    await advance(ANCHOR_SEARCH_MS);
    expect(card()).toBeNull();
  });

  it("opens by itself beside its anchor without taking the focus", async () => {
    render(<GuideHost />);
    const input = document.createElement("input");
    document.body.append(input);
    anchors.push(input);
    input.focus();
    anchor("worktree.mode");

    await play("auto");

    expect(card()).toHaveAccessibleName("Give each agent its own copy");
    expect(card()).toHaveAttribute("data-state", "guide");
    expect(screen.getByRole("status")).toHaveTextContent("Give each agent its own copy");
    expect(document.querySelector("[data-guide-ring]")).not.toBeNull();
    expect(document.activeElement).toBe(input);
    expect(mocks.suppress).toHaveBeenLastCalledWith(true);
    expect(screen.getByText("Step 1 of 2")).toBeInTheDocument();
  });

  it("takes the focus when the user asked for it, and gives it back", async () => {
    render(<GuideHost />);
    const opener = anchor("agents.compose");
    opener.focus();
    anchor("worktree.mode");

    await play("user");
    expect(document.activeElement).toBe(button("Next"));
    expect(card()).toHaveAttribute("data-state", "open");
    expect(screen.queryByRole("button", { name: "Don't show guides" })).toBeNull();

    fireEvent.click(button("Close guide"));
    expect(card()).toBeNull();
    expect(mocks.markSeen).toHaveBeenCalledWith("worktrees");
    expect(document.activeElement).toBe(opener);
  });

  it("notes when a guide was last on screen, for the next one to wait", async () => {
    render(<GuideHost />);
    anchor("worktree.mode");
    await play("user");
    await advance(60_000);
    fireEvent.click(button("Close guide"));
    expect(Number(localStorage.getItem(LAST_GUIDE_KEY))).toBe(Date.now());
  });

  it("leaves Escape to the app unless the focus is in the card", async () => {
    render(<GuideHost />);
    anchor("worktree.mode");
    await play("auto");

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(appEscape).toHaveReturnedWith(false);
    expect(card()).not.toBeNull();

    appEscape.mockClear();
    act(() => button("Next").focus());
    fireEvent.keyDown(button("Next"), { key: "Escape" });
    expect(appEscape).not.toHaveBeenCalled();
    expect(card()).toBeNull();
    expect(mocks.markSeen).toHaveBeenCalledWith("worktrees");
  });

  it("is not closed by a press elsewhere", async () => {
    render(<GuideHost />);
    anchor("worktree.mode");
    await play("auto");
    fireEvent.pointerDown(document.body);
    fireEvent.click(document.body);
    expect(card()).not.toBeNull();
  });

  it("walks its steps and marks the guide seen at the end", async () => {
    render(<GuideHost />);
    anchor("worktree.mode");
    anchor("worktree.branch");
    await play("auto");

    fireEvent.click(button("Next"));
    expect(card()).toHaveAccessibleName("Choose where it starts");
    fireEvent.click(button("Back"));
    expect(card()).toHaveAccessibleName("Give each agent its own copy");
    fireEvent.click(button("Next"));
    fireEvent.click(button("Got it"));
    expect(card()).toBeNull();
    expect(mocks.markSeen).toHaveBeenCalledWith("worktrees");
    expect(mocks.setEnabled).not.toHaveBeenCalled();
  });

  it("turns the guides off and says where to turn them on", async () => {
    render(<GuideHost />);
    anchor("worktree.mode");
    await play("auto");
    fireEvent.click(button("Don't show guides"));
    await advance(0);
    expect(mocks.setEnabled).toHaveBeenCalledWith(false);
    expect(mocks.markSeen).toHaveBeenCalledWith("worktrees");
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining("Settings → Guides"));
    expect(card()).toBeNull();
  });

  it("does not say the guides are off when that could not be saved", async () => {
    mocks.setEnabled.mockResolvedValueOnce(false);
    render(<GuideHost />);
    anchor("worktree.mode");
    await play("auto");
    fireEvent.click(button("Don't show guides"));
    await advance(0);
    expect(card()).toBeNull();
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("waits for an anchor, then skips to a step that has one", async () => {
    render(<GuideHost />);
    anchor("agents.layout");
    await play("auto", "agents-grids");
    expect(card()).toBeNull();

    await advance(ANCHOR_SEARCH_MS);
    await advance(200);
    expect(card()).toHaveAccessibleName("Lay them out your way");
    expect(mocks.markSeen).not.toHaveBeenCalled();
  });

  it("gives up without marking it seen when no step has an anchor", async () => {
    render(<GuideHost />);
    await play("auto");
    await advance(ANCHOR_SEARCH_MS);
    expect(useGuideStore.getState().playing).toBeNull();
    expect(mocks.markSeen).not.toHaveBeenCalled();
  });

  it("ends it when nothing is left after the steps shown", async () => {
    render(<GuideHost />);
    anchor("worktree.mode");
    await play("auto");
    fireEvent.click(button("Next"));
    await advance(ANCHOR_SEARCH_MS);
    expect(useGuideStore.getState().playing).toBeNull();
    expect(mocks.markSeen).toHaveBeenCalledWith("worktrees");
  });

  it("closes unseen when the surface of an automatic guide leaves", async () => {
    render(<GuideHost />);
    const element = anchor("worktree.mode");
    await play("auto");
    element.remove();
    await advance(200);
    await advance(ANCHOR_LOST_MS);
    expect(useGuideStore.getState().playing).toBeNull();
    expect(mocks.markSeen).not.toHaveBeenCalled();
  });

  it("shows a replay on its own when its anchor is nowhere", async () => {
    render(<GuideHost />);
    await play("user");
    expect(card()).toBeNull();
    await advance(ANCHOR_SEARCH_MS);
    expect(card()).toHaveAccessibleName("Give each agent its own copy");
    expect(document.querySelector("[data-guide-ring]")).toBeNull();
    expect(document.activeElement).toBe(button("Next"));

    // And hangs on it once it turns up.
    anchor("worktree.mode");
    await advance(200);
    expect(document.querySelector("[data-guide-ring]")).not.toBeNull();
  });

  it("does not leave the screen for long when a later step has no anchor", async () => {
    render(<GuideHost />);
    anchor("worktree.mode");
    await play("user");
    act(() => button("Next").focus());
    fireEvent.click(button("Next"));
    await advance(ANCHOR_NEXT_MS + 100);
    expect(card()).toHaveAccessibleName("Choose where it starts");
    expect(card()?.closest(".opacity-0")).toBeNull();
    expect(document.activeElement).toBe(button("Got it"));
  });

  it("reads out the steps the user goes to, not the first, which the focus reads", async () => {
    render(<GuideHost />);
    anchor("worktree.mode");
    anchor("worktree.branch");
    await play("user");
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(button("Next"));
    expect(screen.getByRole("status")).toHaveTextContent("Choose where it starts");
  });

  it("starts again, with the focus, when the guide on screen is replayed", async () => {
    render(<GuideHost />);
    const elsewhere = anchor("agents.compose");
    anchor("worktree.mode");
    anchor("worktree.branch");
    await play("user");
    fireEvent.click(button("Next"));
    elsewhere.focus();
    await play("user");
    expect(card()).toHaveAccessibleName("Give each agent its own copy");
    expect(document.activeElement).toBe(button("Next"));
  });

  it("steps aside while a modal is open", async () => {
    render(<GuideHost />);
    anchor("worktree.mode");
    await play("auto");
    await act(async () => document.body.setAttribute(MODAL_OPEN_ATTRIBUTE, ""));
    await advance(50);
    // No stylesheet in the test DOM: the class is what hides it.
    expect(card()?.closest(".opacity-0")).not.toBeNull();
    expect(mocks.suppress).toHaveBeenLastCalledWith(false);
    await act(async () => document.body.removeAttribute(MODAL_OPEN_ATTRIBUTE));
    await advance(50);
    expect(card()?.closest(".opacity-0")).toBeNull();
  });
});

describe("GuideHost on a tour", () => {
  const TOUR: readonly GuideId[] = ["worktrees", "agents-grids"];
  const NEXT = "Next guide Several agents side by side";

  async function playToLastStep() {
    render(<GuideHost />);
    anchor("worktree.mode");
    anchor("worktree.branch");
    await play("user", "worktrees", TOUR);
    expect(screen.getByText("What's new · 1 of 2")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: NEXT })).toBeNull();
    fireEvent.click(button("Next"));
  }

  it("leads from its last step to the next guide", async () => {
    await playToLastStep();
    expect(document.activeElement).toBe(button(NEXT));
    expect(button("Finish")).toBeInTheDocument();

    fireEvent.click(button(NEXT));
    expect(mocks.markSeen).toHaveBeenCalledWith("worktrees");
    expect(mocks.open).toHaveBeenCalledWith("agents-grids", TOUR);
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("says what is left when the user leaves midway, and where it is", async () => {
    await playToLastStep();
    fireEvent.click(button("Finish"));
    expect(card()).toBeNull();
    expect(mocks.markSeen).toHaveBeenCalledWith("worktrees");
    expect(mocks.toast).toHaveBeenCalledWith("1 guide left to discover", expect.anything());

    mocks.toast.mock.lastCall?.[1].action.onClick();
    expect(mocks.openSettings).toHaveBeenCalledWith("all-guides");
  });

  it("ends like any guide on its last one", async () => {
    // Even when what came before could not be read as seen.
    render(<GuideHost />);
    anchor("agents.layout");
    await play("user", "agents-grids", TOUR);
    await advance(ANCHOR_SEARCH_MS);
    expect(screen.getByText("What's new · 2 of 2")).toBeInTheDocument();
    fireEvent.click(button("Next"));
    fireEvent.click(button("Next"));
    fireEvent.click(button("Got it"));
    expect(card()).toBeNull();
    expect(mocks.toast).not.toHaveBeenCalled();
  });
});
