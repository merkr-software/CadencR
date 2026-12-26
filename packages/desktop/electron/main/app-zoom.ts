import { z } from "zod";
import { DESKTOP_ZOOM_SETTING, parseZoomLevel, zoomFactor } from "../../src/shared/zoom-level";
import { getRuntimeConfig, type RuntimeConfig } from "./runtime-config";

// A local read of one setting; past this the window opens at the default level
// and the renderer applies the setting once it has loaded it.
const STARTUP_READ_TIMEOUT_MS = 1000;

const settingValueSchema = z.object({ value: z.string().nullable() });

/**
 * The zoom factor of the main window, kept for the documents it will load.
 *
 * The app zoom never goes through `webContents.setZoomFactor`. Chromium stores
 * that level per host, and per whole URL for a page without one: the packaged
 * renderer is a `file://` page with a hash router, so each `#/route` got its own
 * persisted level and a route without one fell back to 100%.
 *
 * The preload applies it with `webFrame.setZoomFactor`, which Electron turns into
 * Chromium's temporary zoom level: it belongs to the view, so a same-document
 * navigation keeps it and nothing is persisted. (Measured on Electron 42; recheck
 * on upgrades, as Electron's docs still describe the zoom as per-origin.) A new
 * document — a reload, crash recovery, a reopened window — can start without it,
 * so the preload asks for the factor kept here before the page's first script.
 */
export class AppZoom {
  private factor: number | null = null;
  private readonly listeners = new Set<(factor: number) => void>();

  /** The factor to open a document at, or null before any is known. */
  current(): number | null {
    return this.factor;
  }

  /** Records the factor the renderer applies. */
  remember(factor: number): void {
    if (this.factor === factor) return;
    this.factor = factor;
    for (const listener of this.listeners) listener(factor);
  }

  /** Called with each new factor: a native view over the page has its own zoom to set. */
  onChange(listener: (factor: number) => void): void {
    this.listeners.add(listener);
  }

  /**
   * Reads the desktop level from the service, so the first window opens at it
   * rather than at 100% until the renderer has loaded its settings. A known
   * factor is kept: a service restart does not need it again.
   */
  async loadStoredLevel(config: RuntimeConfig, fetchImpl: typeof fetch = fetch): Promise<void> {
    if (this.factor !== null) return;
    if (!config.authToken) throw new Error("Service credential is unavailable.");
    const response = await fetchImpl(
      `${config.baseUrl}/api/workspace/settings/${DESKTOP_ZOOM_SETTING}`,
      {
        headers: { "x-cadencr-token": config.authToken },
        signal: AbortSignal.timeout(STARTUP_READ_TIMEOUT_MS),
        redirect: "error",
      },
    );
    if (!response.ok) throw new Error(`The zoom setting returned HTTP ${response.status}.`);
    const { value } = settingValueSchema.parse(await response.json());
    // A level the renderer applied meanwhile is newer than this read.
    this.factor ??= zoomFactor(parseZoomLevel(value));
  }
}

export const appZoom = new AppZoom();

/**
 * Reads the stored level once the service is up, before the window opens. It
 * never rejects: only the first frames depend on it, and the renderer loads the
 * same setting itself and reports a failure to the user.
 */
export async function readStoredAppZoom(): Promise<void> {
  try {
    await appZoom.loadStoredLevel(getRuntimeConfig());
  } catch (error) {
    console.warn("The window opens at the default zoom: its setting could not be read.", error);
  }
}
