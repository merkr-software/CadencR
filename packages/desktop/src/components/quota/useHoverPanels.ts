import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from "react";

/** Long enough to cross a neighbour on the way to the open panel. */
const OPEN_DELAY_MS = 120;
/** Long enough to reach the panel from its trigger. */
const CLOSE_DELAY_MS = 220;

export type HoverPanels = ReturnType<typeof useHoverPanels>;

/**
 * Panels of which one is open at a time: on hover, for as long as the pointer
 * is on the trigger or the panel, or on a click (keyboard and touch included),
 * until dismissed.
 */
export function useHoverPanels() {
  const [open, setOpen] = useState<{ id: string; pinned: boolean } | null>(null);
  // Outlives the state: the focus goes back once the closing animation ends.
  const heldFocus = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const later = useCallback((delay: number, act: () => void) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(act, delay);
  }, []);
  const leave = useCallback(() => {
    later(CLOSE_DELAY_MS, () => setOpen((current) => (current?.pinned ? current : null)));
  }, [later]);

  const panel = (id: string) => ({
    open: open?.id === id,
    close: () => {
      clearTimeout(timer.current);
      heldFocus.current = false;
      setOpen(null);
    },
    onOpenChange: (next: boolean) => {
      clearTimeout(timer.current);
      setOpen(next ? { id, pinned: true } : null);
    },
    triggerProps: {
      onPointerEnter: (event: PointerEvent) => {
        if (event.pointerType !== "mouse") return;
        later(OPEN_DELAY_MS, () =>
          setOpen((current) => (current?.pinned ? current : { id, pinned: false })),
        );
      },
      onPointerLeave: leave,
      // A click keeps the panel the pointer already opened, rather than toggle it.
      onClick: (event: MouseEvent) => {
        if (open?.id !== id || open.pinned) return;
        event.preventDefault();
        heldFocus.current = true;
        setOpen({ id, pinned: true });
      },
    },
    contentProps: {
      onPointerEnter: () => clearTimeout(timer.current),
      onPointerLeave: leave,
      // Hovering never takes the focus away from what the user is typing in.
      onOpenAutoFocus: (event: Event) => {
        heldFocus.current = open?.pinned ?? false;
        if (!heldFocus.current) event.preventDefault();
      },
      onCloseAutoFocus: (event: Event) => {
        if (!heldFocus.current) event.preventDefault();
      },
    },
  });
  return { panel };
}
