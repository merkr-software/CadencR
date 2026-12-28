import { useEffect, useRef } from "react";
import { useSetting } from "@/hooks/useSetting";
import type { AppLaunch } from "@/lib/app-launch";
import { APP_VERSION } from "@/lib/app-version";
import { isDesktopShell } from "@/lib/desktop-bridge";
import { NEWCOMER_BASELINE } from "@/lib/guides/guide-eligibility";
import { recordInstalledVersion } from "@/lib/guides/guide-novelty";
import { GUIDES_BASELINE_KEY } from "@/lib/guides/guide-settings";
import { readGuideStorage, writeGuideStorage } from "@/lib/guides/guide-storage";

/** A baseline the backend has yet to confirm: only one launch can tell it. */
export const PENDING_BASELINE_KEY = "cadencr.guides.pendingBaseline";

function baselineFor(launch: AppLaunch): string {
  if (launch.kind === "first") return NEWCOMER_BASELINE;
  return launch.kind === "updated" ? launch.previousVersion : APP_VERSION;
}

/**
 * Records, once, the version this user started from: guides of what came after
 * it may open by themselves. Only the desktop app knows what it ran before.
 */
export function useRecordGuideBaseline(launch: AppLaunch): void {
  const enabled = isDesktopShell();
  const { value, setValue, isFetched, error } = useSetting(GUIDES_BASELINE_KEY, { enabled });
  const written = useRef(false);
  useEffect(() => {
    if (!enabled || launch.kind === "same") return;
    if (launch.kind === "first") recordInstalledVersion();
    if (readGuideStorage(PENDING_BASELINE_KEY) === null) {
      writeGuideStorage(PENDING_BASELINE_KEY, baselineFor(launch));
    }
  }, [enabled, launch]);
  useEffect(() => {
    if (!isFetched || error) return;
    if (value !== null) {
      writeGuideStorage(PENDING_BASELINE_KEY, null);
      return;
    }
    if (written.current) return;
    written.current = true;
    const baseline = readGuideStorage(PENDING_BASELINE_KEY) ?? baselineFor(launch);
    // Never over a value another window wrote meanwhile.
    void setValue((confirmed) => (confirmed === null ? baseline : null), { compareAndSwap: true });
  }, [error, isFetched, launch, setValue, value]);
}
