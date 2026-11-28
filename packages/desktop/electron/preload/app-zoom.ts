import { ipcRenderer, webFrame } from "electron";
import { APP_ZOOM_CHANNELS } from "../../src/shared/zoom-level";

// The app zoom is a zoom of this view, never one stored per URL: see
// electron/main/app-zoom.ts.

/**
 * Runs before the page's first script: opens the document at the factor main
 * keeps, or 100% when it knows none. Either way, any level Chromium persisted
 * for this URL stays hidden.
 */
export function applyDocumentAppZoom(): void {
  const factor: unknown = ipcRenderer.sendSync(APP_ZOOM_CHANNELS.current);
  webFrame.setZoomFactor(typeof factor === "number" && factor > 0 ? factor : 1);
}

/** Main validates and keeps the factor for the next document, then it applies. */
export async function setAppZoom(factor: number): Promise<void> {
  await ipcRenderer.invoke(APP_ZOOM_CHANNELS.set, factor);
  webFrame.setZoomFactor(factor);
}
