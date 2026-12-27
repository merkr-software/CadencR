import type { PluginTabSummary } from "@/api/generated";

import type { PluginTabOverlayState } from "./PluginTabOverlay";
import { backendUnavailableHere } from "./plugin-tab-access";
import type { GuestPhase } from "./usePluginTabGuest";

/**
 * Why no guest runs for this tab, or `null` when one should. A tab whose
 * backend can't run on this platform gets no guest either — so no broker —
 * rather than a page whose every backend call fails. The presence keeper
 * leases exactly the tabs with a backend this returns `null` for.
 */
export function staticOverlayState(
  summary: PluginTabSummary,
  desktop: boolean,
): PluginTabOverlayState | null {
  if (!desktop) return { kind: "remote" };
  // Blocked while open: `live` turns false, which disposes the guest and its broker.
  if (summary.status === "blocked")
    return { kind: "blocked", reason: summary.blocked_reason ?? null };
  if (summary.status === "invalid") return { kind: "invalid", errors: summary.errors };
  if (backendUnavailableHere(summary)) {
    return { kind: "unavailable", platforms: Object.keys(summary.backend.binary) };
  }
  if (!summary.enablement.effective) return { kind: "disabled" };
  if (!summary.entry_present) {
    return {
      kind: "not-built",
      dir: summary.dir,
      canOpenProject: summary.authoring_project_id != null,
    };
  }
  return null;
}

/** What the placeholder shows until its guest is ready. */
export function guestOverlayState(phase: GuestPhase): PluginTabOverlayState | null {
  switch (phase.kind) {
    case "ready":
      return null;
    case "loading":
    case "recycled":
      return { kind: "loading" };
    case "failed":
      return { kind: "failed", detail: phase.detail };
    case "crashed":
      return { kind: "crashed", detail: phase.detail };
  }
}
