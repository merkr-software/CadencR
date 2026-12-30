import { cn } from "@/lib/utils";

/**
 * The row a pane's view opens with: what to show on the left (`ViewTabList`),
 * its options on the right (`TOOL_BUTTON_CLASS`). One line under it, and no
 * background: it is the top of the pane's surface, which its tab continues.
 */
export const VIEW_ROW_CLASS =
  "flex h-[34px] shrink-0 items-stretch border-b border-border px-1.5 phone:h-11";

/** One choice of the row: its name, and a mark on the row's line when it is shown. */
export function viewTabClass(active: boolean): string {
  return cn(
    "relative flex h-full shrink-0 items-center gap-1.5 px-2 text-[12px] font-medium whitespace-nowrap transition-colors duration-150",
    "after:pointer-events-none after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-t-[2px]",
    active
      ? "text-foreground after:bg-[var(--view-mark,var(--primary))]"
      : "text-muted-foreground hover:text-foreground",
  );
}

/** Focus ring of a choice, inside it: the row clips what sticks out. */
export const VIEW_TAB_FOCUS_CLASS =
  "rounded-[6px] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
