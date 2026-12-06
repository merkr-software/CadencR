import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@/test-utils";
import { PostUpdateChangelogDialog } from "./PostUpdateChangelogDialog";

const changelog = vi.hoisted(() => ({
  fetch: vi.fn<(version: string) => Promise<string | null>>(),
  open: vi.fn<() => Promise<boolean>>(),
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
});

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
