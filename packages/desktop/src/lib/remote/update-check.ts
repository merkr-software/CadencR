/**
 * Detect when the host is serving newer frontend code than the one this PWA is
 * running. An installed iOS standalone PWA has no reload button, so it can sit
 * on stale code indefinitely; we surface a "reload" prompt when the served build
 * differs from the running one.
 *
 * The signal is the per-build `buildId` emitted into `build-info.json` (~222 B)
 * and baked into the bundle as `__APP_BUILD_ID__` — so it changes on *every*
 * build without downloading the full `index.html`. Pairs with the server's
 * `Cache-Control: no-cache` on non-`/assets/*` paths, so the `no-store` fetch
 * below always reflects the build currently on disk.
 */

declare const __APP_BUILD_ID__: string | undefined;

/**
 * Whether this document booted from a packaged build (a hashed `/assets/*.js`
 * entry). Keeps the check inert in dev builds, where Vite serves `/src/main.tsx`
 * and does not emit `build-info.json`.
 */
function hasPackagedEntry(): boolean {
  if (typeof document === "undefined") return false;
  return document.querySelector('script[type="module"][src*="/assets/"]') !== null;
}

/** The `buildId` baked into the running renderer bundle, or null outside packaged builds. */
function runningBuildId(): string | null {
  if (!hasPackagedEntry()) return null;
  if (typeof __APP_BUILD_ID__ !== "string" || __APP_BUILD_ID__.length === 0) return null;
  return __APP_BUILD_ID__;
}

function buildIdFromPayload(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null || !("buildId" in payload)) return null;
  return typeof payload.buildId === "string" && payload.buildId.length > 0 ? payload.buildId : null;
}

/** Fetch the freshly-served `build-info.json` (bypassing all caches) and read its `buildId`. */
async function servedBuildId(): Promise<string | null> {
  const res = await fetch(`${location.origin}/build-info.json`, { cache: "no-store" });
  if (!res.ok) throw new Error(`build-info.json fetch failed (HTTP ${res.status})`);
  return buildIdFromPayload(await res.json());
}

/**
 * True when the host serves a different build than the running one.
 * Returns false (rather than throwing) when either side is unknown — a transient
 * fetch failure or a dev build should never nag the user to reload.
 */
export async function isUpdateAvailable(): Promise<boolean> {
  const running = runningBuildId();
  if (!running) return false;
  try {
    const served = await servedBuildId();
    return served !== null && served !== running;
  } catch (err) {
    // Background poll: a transient network blip is not a user-facing failure and
    // must not nag a reload (the next focus/interval check retries) — but leave a
    // breadcrumb so a *persistent* failure is debuggable rather than invisible.
    console.warn("Remote update check failed:", err);
    return false;
  }
}
