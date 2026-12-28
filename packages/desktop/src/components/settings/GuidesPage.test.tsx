import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@/test-utils";
import { GUIDES } from "@/lib/guides/guide-catalog";
import { guidesNewSince } from "@/lib/guides/guide-eligibility";
import { GuidesPage } from "./GuidesPage";

const mocks = vi.hoisted(() => ({
  open: vi.fn<(id: string, tour?: readonly string[]) => void>(),
  setEnabled: vi.fn<(next: boolean) => void>(),
  isPending: false,
  phone: false,
  preferences: {
    enabled: true,
    isSaving: false,
    isReady: true,
    hasFailed: false,
    seen: new Set<string>(),
    baseline: "0.17.3" as string | null,
  },
}));

vi.mock("@/lib/guides/guide-settings", () => ({
  useGuidePreferences: () => ({ ...mocks.preferences, setEnabled: mocks.setEnabled }),
}));
vi.mock("@/components/guides/useOpenGuide", () => ({
  useOpenGuide: () => ({ open: mocks.open, isPending: mocks.isPending }),
}));
vi.mock("@/components/guides/illustrations/GuideIllustration", () => ({
  GuideIllustration: () => null,
}));
vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => mocks.phone }));

const grids = () => screen.getByRole("group", { name: "Several agents side by side" });
const worktrees = () => screen.getByRole("group", { name: "One worktree per conversation" });

beforeEach(() => {
  mocks.open.mockReset();
  mocks.setEnabled.mockReset();
  mocks.isPending = false;
  mocks.phone = false;
  mocks.preferences = {
    enabled: true,
    isSaving: false,
    isReady: true,
    hasFailed: false,
    seen: new Set(),
    baseline: "0.17.3",
  };
});

describe("GuidesPage", () => {
  it("says of each guide its length, and whether it is new or seen", () => {
    mocks.preferences.seen = new Set(["worktrees"]);
    render(<GuidesPage />);
    expect(within(grids()).getByText("3 steps")).toBeInTheDocument();
    expect(within(grids()).getByText("New in 0.18")).toBeInTheDocument();
    expect(within(grids()).queryByText("Seen")).not.toBeInTheDocument();
    expect(within(worktrees()).getByText("Seen")).toBeInTheDocument();
    expect(within(worktrees()).queryByText(/^New in/)).not.toBeInTheDocument();
  });

  it("calls nothing new for a newcomer", () => {
    mocks.preferences.baseline = "0.0.0";
    render(<GuidesPage />);
    expect(screen.queryByText(/^New in/)).not.toBeInTheDocument();
  });

  it("shows a guide, or replays a seen one, even with guides off", () => {
    mocks.preferences.enabled = false;
    mocks.preferences.seen = new Set(["worktrees"]);
    render(<GuidesPage />);
    act(() => within(grids()).getByRole("button", { name: "Show me" }).click());
    act(() => within(worktrees()).getByRole("button", { name: "Replay" }).click());
    expect(mocks.open.mock.calls).toEqual([
      ["agents-grids", undefined],
      ["worktrees", undefined],
    ]);
  });

  it("offers a tour of what updates brought while several are unseen", () => {
    const discover = () => screen.queryByRole("button", { name: "Discover what's new" });
    const news = guidesNewSince(GUIDES, "0.17.3", new Set()).map(({ id }) => id);
    mocks.preferences.seen = new Set(news.slice(2));
    const { unmount } = render(<GuidesPage />);
    act(() => discover()?.click());
    expect(mocks.open).toHaveBeenCalledWith(news[0], news.slice(0, 2));
    unmount();

    mocks.preferences.seen = new Set(news.slice(1));
    render(<GuidesPage />);
    expect(discover()).not.toBeInTheDocument();
  });

  it("groups the guides, and filters them by what they say", () => {
    render(<GuidesPage />);
    const checking = () => screen.queryByRole("region", { name: "Checking their work" });
    expect(checking()).toContainElement(
      screen.getByRole("group", { name: "Review what an agent changed" }),
    );
    const filter = screen.getByRole("searchbox", { name: "Find a guide" });
    // A word of a step, not of the title.
    fireEvent.change(filter, { target: { value: "full-height COLUMNS" } });
    expect(screen.getAllByRole("group")).toEqual([grids()]);
    expect(checking()).not.toBeInTheDocument();

    fireEvent.change(filter, { target: { value: "zzz" } });
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
    expect(screen.getByText("No guide matches “zzz”.")).toBeInTheDocument();
  });

  it("locks the buttons while a guide opens", () => {
    mocks.isPending = true;
    render(<GuidesPage />);
    for (const row of [grids(), worktrees()]) {
      expect(within(row).getByRole("button", { name: "Show me" })).toBeDisabled();
    }
  });

  it("writes the switch and waits for the preferences to offer it", () => {
    const { rerender } = render(<GuidesPage />);
    const toggle = screen.getByRole("switch", { name: /Show guides/ });
    act(() => toggle.click());
    expect(mocks.setEnabled).toHaveBeenCalledWith(false);
    expect(toggle).toBeChecked();

    mocks.preferences = { ...mocks.preferences, isReady: false };
    rerender(<GuidesPage />);
    expect(screen.getByRole("switch", { name: /Show guides/ })).toBeDisabled();
  });

  it("says so when the preferences cannot be read, and still offers the guides", () => {
    mocks.preferences = { ...mocks.preferences, isReady: false, hasFailed: true };
    render(<GuidesPage />);
    expect(screen.getByText(/Could not load your guide settings/)).toBeInTheDocument();
    expect(within(grids()).getByRole("button", { name: "Show me" })).toBeEnabled();
  });

  it("says guides are for the desktop layout instead of offering them on a phone", () => {
    mocks.phone = true;
    render(<GuidesPage />);
    expect(
      screen.getByText("For now, guides play in the desktop layout only."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Show me|Replay/ })).not.toBeInTheDocument();
  });
});
