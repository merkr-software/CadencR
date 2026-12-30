import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { XIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import { isCloseKey } from "./close-key";
import { VIEW_TAB_FOCUS_CLASS, viewTabClass } from "./view-tab-classes";

/** What stays readable of a name when the row runs short. */
const MIN_LABEL_CHARS = 10;

interface DocTabProps extends Omit<ComponentPropsWithoutRef<"div">, "onSelect" | "title"> {
  /** What is open, cut with an ellipsis when the row runs short. */
  label: string;
  /** Tooltip: the full path or address. */
  title: string;
  icon: ReactNode;
  active: boolean;
  /** Unsaved work: a dot stands where the cross comes. */
  dirty?: boolean;
  closeLabel: string;
  closeDisabled?: boolean;
  onSelect: () => void;
  onClose: () => void;
}

/**
 * A document in a view's row: an open file, a browser page. The tab and its
 * cross are two buttons side by side, never one inside the other; the cross
 * stays out of the arrow-key order, where Delete does the same.
 *
 * The other props land on the wrapper, so a context menu or a drag surface can
 * be the tab (`asChild`).
 */
export const DocTab = forwardRef<HTMLDivElement, DocTabProps>(function DocTab(
  {
    label,
    title,
    icon,
    active,
    dirty = false,
    closeLabel,
    closeDisabled,
    onSelect,
    onClose,
    className,
    style,
    ...wrapper
  },
  ref,
) {
  return (
    <div
      {...wrapper}
      ref={ref}
      role="presentation"
      data-view-tab
      // Long names give way first, and a short one is never cut: past that, the
      // row scrolls. The pixels are the paddings, the icon and its gap.
      style={{ minWidth: `calc(52px + ${Math.min(label.length, MIN_LABEL_CHARS)}ch)`, ...style }}
      className={cn(
        viewTabClass(active),
        "group/doc max-w-44 shrink pr-6 phone:pr-9",
        // What you are looking at keeps its name.
        active && "shrink-0",
        className,
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={active}
        tabIndex={active ? 0 : -1}
        title={title}
        onClick={onSelect}
        onKeyDown={(event) => {
          if (closeDisabled || !isCloseKey(event)) return;
          event.preventDefault();
          onClose();
        }}
        // The whole tab takes the click, up to the cross.
        className={cn(
          "flex h-full min-w-0 flex-1 items-center gap-1.5 text-left before:absolute before:inset-0",
          VIEW_TAB_FOCUS_CLASS,
        )}
      >
        {icon}
        <span className="min-w-0 truncate">{label}</span>
      </button>
      <button
        type="button"
        tabIndex={-1}
        aria-label={closeLabel}
        disabled={closeDisabled}
        onClick={onClose}
        className={cn(
          "absolute top-1/2 right-1 flex size-4 -translate-y-1/2 items-center justify-center rounded-[4px]",
          "text-muted-foreground transition-opacity hover:bg-foreground/[0.09] hover:text-foreground phone:size-8 phone:right-0",
          "can-hover:opacity-0 group-hover/doc:opacity-100 group-focus-within/doc:opacity-100",
          (active || dirty) && "can-hover:opacity-100",
        )}
      >
        {/* Both stay mounted: a pressed node that leaves the DOM loses its click. */}
        {dirty && (
          <span
            aria-hidden
            className="pointer-events-none size-[7px] rounded-full bg-foreground can-hover:group-hover/doc:hidden"
          />
        )}
        <XIcon
          aria-hidden
          className={cn(
            "pointer-events-none size-3",
            dirty && "hidden can-hover:group-hover/doc:block",
          )}
        />
      </button>
    </div>
  );
});
