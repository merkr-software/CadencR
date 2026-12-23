import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { featureUse } from "@/api/generated";
import { setReplacedTabs, showBuiltinTab } from "@/lib/plugin-tabs/builtin-fallback";
import { setFeatureReporting, trackFeature, trackGitView, trackPane } from "./feature-usage";

vi.mock("@/api/generated", () => ({ featureUse: vi.fn() }));

const reported = (): unknown[] => vi.mocked(featureUse).mock.calls.map(([use]) => use.feature);

let startedAt = Date.now();

beforeEach(() => {
  vi.useFakeTimers();
  // What the module remembers outlives a test: start past its window.
  startedAt += 60 * 60_000;
  vi.setSystemTime(startedAt);
  setFeatureReporting(true);
  vi.mocked(featureUse).mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  setFeatureReporting(false);
  vi.useRealTimers();
});

describe("feature use reports", () => {
  it("skips repeats for a minute, per feature", () => {
    trackFeature("command_palette");
    trackFeature("command_palette");
    trackFeature("theme_picker");
    expect(reported()).toEqual(["command_palette", "theme_picker"]);
    vi.advanceTimersByTime(60_000);
    trackFeature("command_palette");
    expect(reported()).toHaveLength(3);
  });

  it("stays silent on a failure and reports the next use", async () => {
    vi.mocked(featureUse).mockRejectedValueOnce(new Error("offline"));
    trackFeature("image_viewer");
    await vi.advanceTimersByTimeAsync(0);
    trackFeature("image_viewer");
    expect(reported()).toEqual(["image_viewer", "image_viewer"]);
  });

  it("sends nothing while usage analytics are off, and the next use once on", () => {
    setFeatureReporting(false);
    trackFeature("command_palette");
    expect(featureUse).not.toHaveBeenCalled();
    setFeatureReporting(true);
    trackFeature("command_palette");
    expect(reported()).toEqual(["command_palette"]);
  });

  it("names panes and Git views, except the ones everyone has", () => {
    trackPane(1, "agent");
    trackPane(1, null);
    trackPane(1, "terminal");
    trackPane(1, "plugin:acme-board");
    trackGitView("uncommitted");
    trackGitView("graph");
    expect(reported()).toEqual(["pane_terminal", "pane_custom_tab", "git_view_commits"]);
  });

  it("counts what a replaced built-in's place shows", () => {
    setReplacedTabs(2, { git: "vcs" }, { git: "vcs" });
    trackPane(2, "git");
    showBuiltinTab(2, "git");
    trackPane(2, "git");
    expect(reported()).toEqual(["pane_custom_tab", "pane_git"]);
  });
});
