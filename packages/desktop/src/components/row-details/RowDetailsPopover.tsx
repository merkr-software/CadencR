import { useId, useRef, type ReactElement, type RefObject } from "react";
import { RowDetails, type RowDetailsProps } from "./RowDetails";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useRowDetailsHover } from "@/hooks/useRowDetailsHover";
import { useSidebarEdgeAnchor } from "@/hooks/useSidebarEdgeAnchor";
import { returnLostFocus } from "@/lib/focus-navigation";
import { cn } from "@/lib/utils";
import { closeRowDetails, holdRowPopover, leaveRowPopover } from "@/stores/row-details-store";

interface RowDetailsPopoverProps extends Omit<RowDetailsProps, "titleId"> {
  rowRef: RefObject<HTMLElement | null>;
  /** Off while the row is being edited in place. */
  disabled?: boolean;
}

/**
 * Everything the sidebar knows about a conversation, beside its row: what the
 * row had no room for, in full. A row that waits for an answer opens its quick
 * reply instead (`useRowDetailsHover`). Mount it next to the row, never inside it:
 * React would carry its clicks to the row, which navigates.
 */
export function RowDetailsPopover({
  rowRef,
  disabled = false,
  ...details
}: RowDetailsPopoverProps): ReactElement | null {
  const isMobile = useIsMobile();
  const open = useRowDetailsHover(rowRef, !disabled && !isMobile);
  return open ? <OpenRowDetails rowRef={rowRef} details={details} /> : null;
}

/** What a click on the details opens takes their place. */
function closing<Args extends unknown[]>(act: (...args: Args) => void): (...args: Args) => void {
  return (...args) => {
    closeRowDetails();
    act(...args);
  };
}

function OpenRowDetails({
  rowRef,
  details,
}: {
  rowRef: RefObject<HTMLElement | null>;
  details: Omit<RowDetailsProps, "titleId">;
}): ReactElement {
  const anchorRef = useSidebarEdgeAnchor(rowRef);
  const titleId = useId();
  const focusBeforeRef = useRef<Element | null>(null);
  return (
    <Popover open modal={false} onOpenChange={closeRowDetails}>
      <PopoverAnchor virtualRef={anchorRef} />
      <PopoverContent
        side="right"
        align="start"
        sideOffset={8}
        collisionPadding={12}
        aria-labelledby={titleId}
        className={cn(
          // Under everything else that floats (`z-50`), another row's quick reply first.
          "z-[49] w-auto overflow-x-hidden overflow-y-auto overscroll-contain p-0 text-xs",
          // Never over the sidebar: with less room it folds into one column.
          "max-w-[max(20rem,var(--radix-popover-content-available-width))]",
          "max-h-[min(var(--radix-popover-content-available-height),46rem)]",
        )}
        onPointerEnter={holdRowPopover}
        onPointerLeave={leaveRowPopover}
        // It only tells: the focus stays where the user is typing or navigating,
        // and goes back there after a press inside took it.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          focusBeforeRef.current = document.activeElement;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnLostFocus(event.target, focusBeforeRef.current);
        }}
        onFocusOutside={(event) => event.preventDefault()}
      >
        <RowDetails
          {...details}
          titleId={titleId}
          onOpenPort={closing(details.onOpenPort)}
          onOpenPr={details.onOpenPr && closing(details.onOpenPr)}
        />
      </PopoverContent>
    </Popover>
  );
}
