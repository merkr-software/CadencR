import type { ComponentPropsWithoutRef } from "react";

const BROWSER_TAB_DRAG_TYPE = "application/x-cadencr-browser-tab";

export interface BrowserTabDragState {
  dragging: boolean;
  dropTarget: boolean;
  acceptsDrop: boolean;
  onDragStart: (tabId: string) => void;
  onDragOver: (tabId: string) => void;
  onDragLeave: (tabId: string) => void;
  onDragEnd: () => void;
}

/** What makes a tab of the strip one that can be dragged, and dropped on. */
export function browserTabDragProps(
  tabId: string,
  busy: boolean,
  drag: BrowserTabDragState,
  onDropTab: (draggedId: string) => void,
): ComponentPropsWithoutRef<"div"> & Record<`data-${string}`, true | undefined> {
  return {
    draggable: !busy,
    "data-dragging": drag.dragging || undefined,
    "data-drop-target": drag.dropTarget || undefined,
    onDragStart: (event) => {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData(BROWSER_TAB_DRAG_TYPE, tabId);
      drag.onDragStart(tabId);
    },
    onDragOver: (event) => {
      if (!drag.acceptsDrop) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      drag.onDragOver(tabId);
    },
    onDragLeave: (event) => {
      const next = event.relatedTarget;
      if (next instanceof Node && event.currentTarget.contains(next)) return;
      drag.onDragLeave(tabId);
    },
    onDragEnd: drag.onDragEnd,
    onDrop: (event) => {
      if (!drag.acceptsDrop) return;
      event.preventDefault();
      const draggedId = event.dataTransfer.getData(BROWSER_TAB_DRAG_TYPE);
      if (draggedId && draggedId !== tabId) onDropTab(draggedId);
      drag.onDragEnd();
    },
  };
}
