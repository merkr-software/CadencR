import { useLayoutEffect } from "react";
import { desktopBridge, isDesktopShell } from "@/lib/desktop-bridge";
import { subscribeZoomApplied } from "@/lib/zoom-coordinator";
import type { BrowserBounds } from "@/shared/browser-types";

/**
 * Native Browser and plugin views paint above the React DOM. Modal overlays
 * hold global suppression until the last one unmounts. Non-modal cards send
 * their rectangles so Electron can detach the views they cover.
 */
let openCount = 0;
const occlusions = new Map<HTMLElement, BrowserBounds>();

function syncSuppression(): void {
  // IPC can fail while the Electron window is closing.
  void desktopBridge.setBrowserSuppressed?.(openCount > 0)?.catch(() => undefined);
}

function syncOcclusions(): void {
  void desktopBridge.setNativeViewOcclusions?.([...occlusions.values()])?.catch(() => undefined);
}

function clearOcclusion(element: HTMLElement): void {
  if (occlusions.delete(element)) syncOcclusions();
}

function measureOcclusion(element: HTMLElement, force = false): void {
  const { x, y, width, height } = element.getBoundingClientRect();
  if (width <= 0 || height <= 0) {
    clearOcclusion(element);
    return;
  }
  const previous = occlusions.get(element);
  if (
    !force &&
    previous?.x === x &&
    previous.y === y &&
    previous.width === width &&
    previous.height === height
  )
    return;

  occlusions.set(element, { x, y, width, height });
  syncOcclusions();
}

/** Suppress native views for as long as a modal overlay is mounted. */
export function useSuppressBrowserView(active = true): void {
  useLayoutEffect(() => {
    if (!active || !isDesktopShell()) return;
    openCount += 1;
    syncSuppression();
    return () => {
      openCount -= 1;
      syncSuppression();
    };
  }, [active]);
}

/**
 * Render inside an overlay's Radix `Content` (a dropdown or context menu; not a Select,
 * which keeps its content mounted while closed): Radix mounts that subtree
 * only while open, so the native view is hidden for exactly that window. Putting the hook in the overlay's own wrapper instead
 * would suppress forever — a controlled `open={x}` root stays mounted.
 */
export function SuppressBrowserViewWhileOpen(): null {
  useSuppressBrowserView();
  return null;
}

/** Publish a non-modal card's rectangle until its Radix content unmounts. */
export function SuppressNativeViewsWhenCovered({ element }: { element: HTMLElement | null }): null {
  useLayoutEffect(() => {
    if (!element || !isDesktopShell()) return;
    // The wrapper holds the full footprint while the card scales in and out.
    const wrapper = element.closest<HTMLElement>("[data-radix-popper-content-wrapper]");
    const box = wrapper ?? element;
    const measure = (): void => measureOcclusion(box);
    const sizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    sizeObserver?.observe(box);
    const positionObserver = new MutationObserver(measure);
    if (wrapper)
      positionObserver.observe(wrapper, { attributes: true, attributeFilter: ["style"] });
    const unsubscribeZoomApplied = subscribeZoomApplied(() => measureOcclusion(box, true));
    measure();
    return () => {
      sizeObserver?.disconnect();
      positionObserver.disconnect();
      unsubscribeZoomApplied();
      clearOcclusion(box);
    };
  }, [element]);
  return null;
}
