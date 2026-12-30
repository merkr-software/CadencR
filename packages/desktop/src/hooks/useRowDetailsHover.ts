import { useContext, useId, useLayoutEffect, type RefObject } from "react";
import { SidebarZenHiddenContext } from "@/components/SidebarZenReveal";
import { focusFollowedKeyboardNavigation, useCloseBeforeEscape } from "@/lib/focus-navigation";
import {
  closeRowDetails,
  dismissRow,
  enterRow,
  leaveRow,
  releaseRow,
  useRowDetailsStore,
  type RowQuickReply,
} from "@/stores/row-details-store";
import { quickReplyIconIn } from "@/lib/pending-gate-surface";
import { useSidebarConfigStore } from "@/stores/sidebar-config-store";

/**
 * The quick reply a row opens while it is pointed at: answering comes before
 * reading about the conversation. None when it waits for nothing the sidebar
 * can answer (a plan), nor when the user chose to open it with a click only.
 */
function hoverQuickReply(row: HTMLElement): RowQuickReply | null {
  const mode = useSidebarConfigStore.getState().config.gatePopover;
  return mode === "auto" || mode === "hover" ? quickReplyIconIn(row) : null;
}

/**
 * Whether a sidebar row's details show: once the pointer has rested on it, or
 * the keyboard has moved the focus to it, until they leave or the row is opened. Never
 * for a finger, which has no hover to end. Listens on the row itself, so that
 * every kind of row gets it without wiring its own handlers.
 */
export function useRowDetailsHover(
  rowRef: RefObject<HTMLElement | null>,
  enabled: boolean,
): boolean {
  const key = useId();
  const zenHidden = useContext(SidebarZenHiddenContext);

  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row || !enabled || zenHidden) return undefined;
    const listeners = new AbortController();
    const { signal } = listeners;
    const quickReply = (): RowQuickReply | null => hoverQuickReply(row);
    row.addEventListener(
      "pointerenter",
      (event) => {
        if (event.pointerType !== "touch") enterRow(key, quickReply);
      },
      { signal },
    );
    row.addEventListener("pointerleave", () => leaveRow(key), { signal });
    row.addEventListener("pointerdown", () => dismissRow(key), { signal });
    row.addEventListener(
      "focusin",
      (event) => {
        if (event.target !== row || !focusFollowedKeyboardNavigation()) return;
        enterRow(key, quickReply);
      },
      { signal },
    );
    row.addEventListener("focusout", () => leaveRow(key), { signal });
    row.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Enter" || event.key === " ") dismissRow(key);
      },
      { signal },
    );
    return () => {
      listeners.abort();
      releaseRow(key);
    };
  }, [enabled, key, rowRef, zenHidden]);

  const open = useRowDetailsStore((state) => state.open?.key === key);
  const visible = open && !zenHidden;
  useCloseBeforeEscape(visible, closeRowDetails);
  return visible;
}
