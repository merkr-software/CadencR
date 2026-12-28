import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@/test-utils";
import { PostUpdateChangelogDialog } from "./PostUpdateChangelogDialog";

const changelog = vi.hoisted(() => ({
  fetch: vi.fn<(version: string) => Promise<string | null>>(),
  open: vi.fn<() => Promise<boolean>>(),
}));

const guides = vi.hoisted(() => ({
  open: vi.fn<(id: string, tour?: readonly string[]) => void>(),
  preferences: { enabled: true, isReady: true, hasFailed: false, seen: new Set<string>() },
  onOpened: null as (() => void) | null,
  phone: false,
  remote: false,
}));

// Two guides of different versions: the real catalog grows with each release.
vi.mock("@/lib/guides/guide-catalog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/guides/guide-catalog")>();
  return { ...actual, GUIDES: [actual.guideById("agents-grids"), actual.guideById("worktrees")] };
});
vi.mock("@/lib/guides/guide-settings", () => ({
  useGuidePreferences: () => guides.preferences,
}));
vi.mock("@/components/guides/useOpenGuide", () => ({
  useOpenGuide: (onOpened: () => void) => {
    guides.onOpened = onOpened;
    return { open: guides.open, isPending: false };
  },
}));
vi.mock("@/components/guides/illustrations/GuideIllustration", () => ({
  GuideIllustration: () => null,
}));
vi.mock("@/components/lazy/new-guides-chunk", async () => ({
  LazyPostUpdateNewGuides: (await import("@/components/guides/PostUpdateNewGuides"))
    .PostUpdateNewGuides,
}));
vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => guides.phone }));
vi.mock("@/lib/remote/device-token", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/remote/device-token")>()),
  isBrowserRemote: () => guides.remote,
}));

vi.mock("@/lib/desktop-bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/desktop-bridge")>();
  return {
    ...actual,
    desktopBridge: { ...actual.desktopBridge, fetchChangelog: changelog.fetch },
  };
});

vi.mock("@/lib/changelog", () => ({
  openFullChangelog: changelog.open,
}));

vi.mock("@/components/lazy/changelog-body-chunk", () => ({
  LazyChangelogBody: () => <p>release notes</p>,
}));

beforeEach(() => {
  changelog.fetch.mockReset().mockResolvedValue("## Notes");
  changelog.open.mockReset();
  guides.open.mockReset();
  guides.preferences = { enabled: true, isReady: true, hasFailed: false, seen: new Set() };
  guides.phone = false;
  guides.remote = false;
});

const GRIDS = "Several agents side by side";
const WORKTREES = "One worktree per conversation";
const DISCOVER = "Discover what's new";
const FIRST_USE =
  "They also open the first time you use the feature, and stay in Settings → Guides.";

function renderUpdate(previousVersion: string, onClose = vi.fn()) {
  return render(<PostUpdateChangelogDialog previousVersion={previousVersion} onClose={onClose} />);
}

describe("PostUpdateChangelogDialog", () => {
  it("names the version the device updated from", async () => {
    render(<PostUpdateChangelogDialog previousVersion="0.15.2" onClose={vi.fn()} />);
    expect(
      screen.getByText("You were on v0.15.2. Here's what's new in this release."),
    ).toBeInTheDocument();
    await waitFor(() => expect(changelog.fetch).toHaveBeenCalledTimes(1));
  });

  it("reports its close on Dismiss", () => {
    const onClose = vi.fn();
    render(<PostUpdateChangelogDialog previousVersion="0.15.2" onClose={onClose} />);
    act(() => screen.getByRole("button", { name: "Dismiss" }).click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes once the full changelog opened, and stays when it could not", async () => {
    const onClose = vi.fn();
    render(<PostUpdateChangelogDialog previousVersion="0.15.2" onClose={onClose} />);
    const viewFull = screen.getByRole("button", { name: "View full changelog" });

    changelog.open.mockResolvedValueOnce(false);
    await act(async () => viewFull.click());
    expect(onClose).not.toHaveBeenCalled();

    changelog.open.mockResolvedValueOnce(true);
    await act(async () => viewFull.click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("PostUpdateChangelogDialog new guides", () => {
  it("offers the guides the update brought, and only those", () => {
    renderUpdate("0.17.3");
    expect(screen.getByRole("heading", { name: "New guides" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: GRIDS })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: WORKTREES })).not.toBeInTheDocument();
    expect(screen.getByText(FIRST_USE)).toBeInTheDocument();
  });

  it("closes the dialog and opens the guide on Show me", () => {
    const onClose = vi.fn();
    renderUpdate("0.17.3", onClose);
    const row = screen.getByRole("group", { name: GRIDS });
    act(() => within(row).getByRole("button", { name: "Show me" }).click());
    // Alone, it is no tour.
    expect(guides.open).toHaveBeenCalledWith("agents-grids", undefined);
    expect(screen.queryByRole("button", { name: DISCOVER })).not.toBeInTheDocument();
    // It stays, busy, while the guide's screen gets ready.
    expect(onClose).not.toHaveBeenCalled();
    act(() => guides.onOpened?.());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("plays several one after the other, from the first or from the one picked", () => {
    renderUpdate("0.0.5");
    act(() => screen.getByRole("button", { name: DISCOVER }).click());
    expect(guides.open).toHaveBeenLastCalledWith("agents-grids", ["agents-grids", "worktrees"]);

    const row = screen.getByRole("group", { name: WORKTREES });
    act(() => within(row).getByRole("button", { name: "Show me" }).click());
    expect(guides.open).toHaveBeenLastCalledWith("worktrees", ["worktrees", "agents-grids"]);
  });

  it("still offers them with guides off, without promising they open by themselves", () => {
    guides.preferences.enabled = false;
    renderUpdate("0.17.3");
    expect(screen.getByRole("group", { name: GRIDS })).toBeInTheDocument();
    expect(screen.queryByText(FIRST_USE)).not.toBeInTheDocument();
    expect(screen.getByText("They stay in Settings → Guides.")).toBeInTheDocument();
  });

  it("holds the section unseen until the preferences arrive", () => {
    guides.preferences.isReady = false;
    renderUpdate("0.17.3");
    expect(screen.queryByRole("button", { name: "Show me" })).not.toBeInTheDocument();
    expect(screen.getByText("New guides")).not.toBeVisible();
  });

  it("offers every new guide when the preferences cannot be read", () => {
    guides.preferences = { ...guides.preferences, isReady: false, hasFailed: true };
    renderUpdate("0.17.3");
    expect(screen.getByRole("button", { name: "Show me" })).toBeVisible();
    expect(screen.queryByText(FIRST_USE)).not.toBeInTheDocument();
  });

  it.each([
    ["there is no new guide", () => undefined, "0.18.0"],
    ["the new one was seen", () => guides.preferences.seen.add("agents-grids"), "0.17.3"],
    ["on a phone", () => (guides.phone = true), "0.17.3"],
    ["in a remote browser", () => (guides.remote = true), "0.17.3"],
  ])("shows no section when %s", (_case, arrange, previousVersion) => {
    arrange();
    renderUpdate(previousVersion);
    expect(screen.queryByText("New guides")).not.toBeInTheDocument();
  });
});
