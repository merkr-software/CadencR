import { useCallback, useState, type ReactElement, type ReactNode, type RefObject } from "react";
import * as Slot from "radix-ui/slot";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  tickLongPressHaptic,
} from "@/components/ui/context-menu";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useTouchLongPress } from "@/hooks/useTouchLongPress";
import { SuppressBrowserViewWhileOpen } from "@/lib/browser-suppression";
import type { RowDetailsProps } from "./RowDetails";
import { RowDetailsPopover } from "./RowDetailsPopover";
import { RowDetailsSheet } from "./RowDetailsSheet";

interface ConversationRowSurfaceProps {
  rowRef: RefObject<HTMLElement | null>;
  details: RowDetailsProps;
  /** The row's menu entries (`ContextMenuActionItem`). */
  menu: ReactNode;
  /** Off while the row is being edited in place. */
  editing?: boolean;
  onOpenConversation: () => void;
  /** Once the menu has gone (`useLabelEditAfterMenu`). */
  onCloseAutoFocus?: (event: Event) => void;
  /** The row: one element that takes the handlers and the ref. */
  children: ReactElement;
}

/**
 * What a sidebar conversation row opens over the page. With a pointer, its
 * details on hover and its menu on a right-click; in the phone layout, one
 * sheet that holds both, on a long press.
 */
export function ConversationRowSurface(props: ConversationRowSurfaceProps): ReactElement {
  return useIsMobile() ? <PhoneRow {...props} /> : <PointerRow {...props} />;
}

function PointerRow({
  rowRef,
  details,
  menu,
  editing = false,
  onCloseAutoFocus,
  children,
}: ConversationRowSurfaceProps): ReactElement {
  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
        <ContextMenuContent onCloseAutoFocus={onCloseAutoFocus}>
          {/* The menu can open over a pane, where a native view would cover it. */}
          <SuppressBrowserViewWhileOpen />
          {menu}
        </ContextMenuContent>
      </ContextMenu>
      <RowDetailsPopover rowRef={rowRef} disabled={editing} {...details} />
    </>
  );
}

function PhoneRow({
  rowRef,
  details,
  menu,
  editing = false,
  onOpenConversation,
  onCloseAutoFocus,
  children,
}: ConversationRowSurfaceProps): ReactElement {
  // Mounted on the first long press, then kept for its exit animation.
  const [sheet, setSheet] = useState<"unmounted" | "open" | "closed">("unmounted");
  const open = sheet === "open";
  const show = useCallback((): void => {
    tickLongPressHaptic();
    setSheet("open");
  }, []);
  const { consumeLongPressClick, onContextMenu, ...press } = useTouchLongPress(show);
  return (
    <>
      <Slot.Root
        // Pressed and opened, it looks like the menu trigger it is on the desktop (`touch-press.css`).
        data-slot="context-menu-trigger"
        data-state={open ? "open" : "closed"}
        // The label editor keeps its own long press (text selection, paste).
        {...(editing ? undefined : press)}
        onContextMenu={(event) => {
          if (editing) return;
          onContextMenu(event);
          // A mouse in a window narrow enough for this layout: its right-click.
          if (event.defaultPrevented) return;
          event.preventDefault();
          show();
        }}
        onClickCapture={(event) => {
          if (!consumeLongPressClick()) return;
          event.preventDefault();
          event.stopPropagation();
        }}
        onDragStartCapture={(event) => {
          // The press that opened the sheet is not the start of a reorder.
          if (!open) return;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {children}
      </Slot.Root>
      {sheet !== "unmounted" && (
        <RowDetailsSheet
          rowRef={rowRef}
          open={open}
          onOpenChange={(next) => setSheet(next ? "open" : "closed")}
          details={details}
          menu={menu}
          onOpenConversation={onOpenConversation}
          onCloseAutoFocus={onCloseAutoFocus}
        />
      )}
    </>
  );
}
