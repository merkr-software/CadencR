import { useLayoutEffect, type RefObject } from "react";
import { SIDEBAR_MIN_WIDTH } from "@/lib/sidebar-width";
import { useToastAnchorStore } from "@/stores/toast-anchor-store";

/** Breathing room between the toast stack and the footer's top edge. */
const FOOTER_GAP = 4;
const SLIDE_PROPERTIES: ReadonlySet<string> = new Set(["transform", "translate"]);

/**
 * While `enabled`, anchors toasts to the sidebar footer: stacked above the
 * footer's top edge (so above the plan limits and any update pill),
 * flush with and as wide as `rowRef`, the Settings row every footer pill
 * shares its width with. The row's parent must be the footer.
 *
 * Re-measures when the footer resizes (an update pill appears, a sidebar drag),
 * when the sidebar resizes (window height) and when its slide-in, or that of
 * the phone's drawer around it, settles. Below the sidebar's minimum width the
 * panel is mid collapse/expand animation, and left of the screen's edge the
 * drawer is still sliding in: nothing is published then, and toasts keep their
 * fallback placement.
 */
export function useToastAnchor(rowRef: RefObject<HTMLElement | null>, enabled: boolean): void {
  useLayoutEffect(() => {
    const row = rowRef.current;
    const footer = row?.parentElement;
    const sidebar = footer?.closest<HTMLElement>("[data-app-sidebar]");
    if (!enabled || !row || !footer || !sidebar) return;
    const { setAnchor } = useToastAnchorStore.getState();

    const sliding = sidebar.closest<HTMLElement>("[data-drawer-panel]") ?? sidebar;

    const measure = (): void => {
      const { left, width } = sidebar.getBoundingClientRect();
      if (width < SIDEBAR_MIN_WIDTH || (sliding !== sidebar && left < 0)) {
        setAnchor(null);
        return;
      }
      const rowRect = row.getBoundingClientRect();
      setAnchor({
        bottom: Math.round(window.innerHeight - footer.getBoundingClientRect().top + FOOTER_GAP),
        left: Math.round(rowRect.left),
        width: Math.round(rowRect.width),
      });
    };
    // The slide-in moves the box without resizing it, which no ResizeObserver
    // sees. Tailwind's `translate-*` animates `translate`, not `transform`.
    const onTransitionEnd = (event: TransitionEvent): void => {
      if (event.target === sliding && SLIDE_PROPERTIES.has(event.propertyName)) measure();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(footer);
    observer.observe(sidebar);
    sliding.addEventListener("transitionend", onTransitionEnd);
    return () => {
      observer.disconnect();
      sliding.removeEventListener("transitionend", onTransitionEnd);
      setAnchor(null);
    };
  }, [rowRef, enabled]);
}
