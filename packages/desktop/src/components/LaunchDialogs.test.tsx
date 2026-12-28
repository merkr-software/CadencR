// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@/test-utils";
import { APP_VERSION } from "@/lib/app-version";
import type { SeasonOffer } from "@/lib/season/season-invite";
import { TEST_SEASON_EVENT } from "@/test-fixtures/season-event";
import { LaunchDialogs } from "./LaunchDialogs";

const LAST_SEEN_VERSION_KEY = "cadencr.lastSeenAppVersion";

const invite = vi.hoisted(() => ({ season: null as SeasonOffer | null }));

const recordGuideBaseline = vi.hoisted(() => vi.fn());

vi.mock("@/components/guides/useRecordGuideBaseline", () => ({
  useRecordGuideBaseline: recordGuideBaseline,
}));

vi.mock("@/lib/season/season-invite", () => ({
  seasonToOffer: () => invite.season,
}));

vi.mock("@/components/PostUpdateChangelogDialog", () => ({
  PostUpdateChangelogDialog: ({
    previousVersion,
    onClose,
  }: {
    previousVersion: string;
    onClose: () => void;
  }) => (
    <button type="button" onClick={onClose}>
      changelog from {previousVersion}
    </button>
  ),
}));

vi.mock("@/components/season/SeasonInviteDialog", () => ({
  SeasonInviteDialog: ({ offer, onDone }: { offer: SeasonOffer; onDone: () => void }) => (
    <button type="button" onClick={onDone}>
      season invite {offer.occurrence}
    </button>
  ),
}));

beforeEach(() => {
  invite.season = { event: TEST_SEASON_EVENT, occurrence: "harvest-2027" };
});

afterEach(() => localStorage.clear());

describe("LaunchDialogs", () => {
  it("shows the changelog first after an update, then the season invite", () => {
    localStorage.setItem(LAST_SEEN_VERSION_KEY, "0.0.1-old");
    render(<LaunchDialogs />);

    const changelog = screen.getByRole("button", { name: "changelog from 0.0.1-old" });
    expect(screen.queryByRole("button", { name: /season invite/ })).toBeNull();
    expect(localStorage.getItem(LAST_SEEN_VERSION_KEY)).toBe(APP_VERSION);

    act(() => changelog.click());
    expect(screen.queryByRole("button", { name: /changelog/ })).toBeNull();
    act(() => screen.getByRole("button", { name: "season invite harvest-2027" }).click());
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("closes the changelog onto nothing when there is no season to offer", () => {
    invite.season = null;
    localStorage.setItem(LAST_SEEN_VERSION_KEY, "0.0.1-old");
    const { container } = render(<LaunchDialogs />);

    act(() => screen.getByRole("button", { name: "changelog from 0.0.1-old" }).click());
    expect(container).toBeEmptyDOMElement();
  });

  it("tells the guides what this launch is, read before it is recorded", () => {
    localStorage.setItem(LAST_SEEN_VERSION_KEY, "0.0.1-old");
    render(<LaunchDialogs />);
    expect(recordGuideBaseline).toHaveBeenLastCalledWith({
      kind: "updated",
      previousVersion: "0.0.1-old",
    });
  });

  it("offers the season mode alone on the very first launch", () => {
    render(<LaunchDialogs />);
    expect(screen.queryByRole("button", { name: /changelog/ })).toBeNull();
    expect(screen.getByRole("button", { name: "season invite harvest-2027" })).toBeInTheDocument();
    expect(localStorage.getItem(LAST_SEEN_VERSION_KEY)).toBe(APP_VERSION);
  });

  it("opens nothing on a plain restart, and leaves the stored version alone", () => {
    localStorage.setItem(LAST_SEEN_VERSION_KEY, APP_VERSION);
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const { container } = render(<LaunchDialogs />);
    expect(container).toBeEmptyDOMElement();
    expect(setItem).not.toHaveBeenCalled();
    setItem.mockRestore();
  });
});
