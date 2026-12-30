import { useLayoutEffect, useState } from "react";
import { desktopBridge, isDesktopShell } from "@/lib/desktop-bridge";
import type { BrowserBounds } from "@/shared/browser-types";

/**
 * The embedded browser is a native `WebContentsView` that always paints above
 * the React DOM, so any overlay rendered over the viewport region (modals,
 * the address-bar autocomplete) would otherwise be hidden behind the guest
 * page. Mounting `useSuppressBrowserView()` asks the main process to hide the
 * native views while the overlay is open.
 *
 * Ref-counted so concurrent overlays (e.g. a dialog opened from within
 * another) compose correctly — the browser only returns once the last one
 * unmounts.
 */
let openCount = 0;
const viewportBounds = new Map<number, BrowserBounds>();
const viewportListeners = new Set<() => void>();

/** Receives the same visible bounds that the browser sends to Electron. */
export function reportBrowserViewportBounds(scopeId: number, bounds: BrowserBounds): void {
  if (bounds.width > 0 && bounds.height > 0) viewportBounds.set(scopeId, bounds);
  else if (!viewportBounds.delete(scopeId)) return;
  viewportListeners.forEach((listener) => listener());
}

function sync(): void {
  // Suppression is best-effort UI polish; a failure must not bubble into the
  // overlay that requested it. The bridge resolves to a no-op off the desktop,
  // and the optional call tolerates partially-mocked bridges in tests.
  void desktopBridge.setBrowserSuppressed?.(openCount > 0)?.catch(() => undefined);
}

/** Suppress the native browser view for as long as the caller is mounted. */
export function useSuppressBrowserView(active = true): void {
  useLayoutEffect(() => {
    if (!active || !isDesktopShell()) return;
    openCount += 1;
    sync();
    return () => {
      openCount -= 1;
      sync();
    };
  }, [active]);
}

/**
 * Render inside an overlay's Radix `Content` (a dropdown menu; not a Select,
 * which keeps its content mounted while closed): Radix mounts that subtree
 * only while open, so the native view is hidden for exactly that window. Putting the hook in the overlay's own wrapper instead
 * would suppress forever — a controlled `open={x}` root stays mounted.
 */
export function SuppressBrowserViewWhileOpen(): null {
  useSuppressBrowserView();
  return null;
}

/** Non-modal cards only hide a native view they would actually cover. */
export function SuppressBrowserViewWhenCovered({ element }: { element: HTMLElement | null }): null {
  const [covered, setCovered] = useState(false);
  useLayoutEffect(() => {
    if (!element || !isDesktopShell()) return;
    const measure = (): void =>
      setCovered(viewportBounds.size > 0 && coversBrowser(element.getBoundingClientRect()));
    viewportListeners.add(measure);
    const sizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    sizeObserver?.observe(element);
    // Radix repositions the card by transforming its wrapper. Its position
    // may change even when neither the card nor the browser changes size.
    const wrapper = element.closest("[data-radix-popper-content-wrapper]");
    const positionObserver = new MutationObserver(measure);
    if (wrapper)
      positionObserver.observe(wrapper, { attributes: true, attributeFilter: ["style"] });
    measure();
    return () => {
      viewportListeners.delete(measure);
      sizeObserver?.disconnect();
      positionObserver.disconnect();
    };
  }, [element]);
  useSuppressBrowserView(element !== null && covered);
  return null;
}

function coversBrowser(card: DOMRect): boolean {
  if (card.width <= 0 || card.height <= 0) return false;
  return [...viewportBounds.values()].some(
    ({ x, y, width, height }) =>
      card.left < x + width && card.right > x && card.top < y + height && card.bottom > y,
  );
}
