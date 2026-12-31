import { useEffect } from "react";
import { featureUse, type TrackedFeature } from "@/api/generated";
import { isReplacementShown } from "@/lib/plugin-tabs/builtin-fallback";
import type { GitViewMode } from "@/components/diff/GitTabToggle";
import type { TabKind } from "@/stores/feature-layout-schema";

/** Repeats within it say nothing new: the service keeps one use per day. */
const REPEAT_WINDOW_MS = 60_000;

const lastReported = new Map<TrackedFeature, number>();
let reporting = false;

/**
 * Whether uses are reported at all: `OnboardingGate` turns it on with usage
 * analytics. It never does on a paired device, which may not report.
 */
export function setFeatureReporting(enabled: boolean): void {
  reporting = enabled;
}

/**
 * Reports that the user reached for a feature only the interface knows about
 * (a panel, a page, a viewer). What a request or a WebSocket command already
 * says is counted by the service: see its `telemetry/feature_routes.rs`.
 *
 * Call it from the user's gesture, never from an effect that also runs when a
 * hidden conversation mounts or settings load. See docs/TELEMETRY.md.
 */
export function trackFeature(feature: TrackedFeature): void {
  if (!reporting) return;
  const now = Date.now();
  const last = lastReported.get(feature);
  if (last !== undefined && now - last < REPEAT_WINDOW_MS) return;
  lastReported.set(feature, now);
  void report(feature);
}

async function report(feature: TrackedFeature): Promise<void> {
  try {
    await featureUse({ feature });
  } catch {
    // Nothing the user can act on, and their action went through: the next use
    // reports it. Settings shows whether usage analytics are delivered.
    lastReported.delete(feature);
  }
}

/** Reports `feature` when the component mounts, or when `active` turns true. */
export function useTrackFeature(feature: TrackedFeature, active = true): void {
  useEffect(() => {
    if (active) trackFeature(feature);
  }, [active, feature]);
}

const PANE_FEATURES: Partial<Record<TabKind, TrackedFeature>> = {
  home: "pane_home",
  terminal: "pane_terminal",
  git: "pane_git",
  editor: "pane_editor",
  browser: "pane_browser",
  preview: "pane_preview",
};

/**
 * The user opened or worked in a tab of the layout `featureId`. The agent's own
 * is every conversation; a custom tab may hold a built-in's place.
 */
export function trackPane(featureId: number, tab: TabKind | null): void {
  if (tab === null || tab === "agent") return;
  const builtin = isReplacementShown(featureId, tab) ? undefined : PANE_FEATURES[tab];
  trackFeature(builtin ?? "pane_custom_tab");
}

const GIT_VIEW_FEATURES: Partial<Record<GitViewMode, TrackedFeature>> = {
  pr: "git_view_pull_request",
  graph: "git_view_commits",
  branches: "git_view_branches",
  stashes: "git_view_stashes",
};

/** The user picked a Git view. The two diffs are the tab's defaults. */
export function trackGitView(view: GitViewMode): void {
  const feature = GIT_VIEW_FEATURES[view];
  if (feature) trackFeature(feature);
}
