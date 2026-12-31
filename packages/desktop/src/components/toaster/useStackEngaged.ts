import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DOMAttributes,
  type RefObject,
  type SyntheticEvent,
} from "react";
import { returnLostFocus } from "@/lib/focus-navigation";

/** Held here, an event never reaches the document, where open layers listen for presses outside them. */
const keepInside = (event: SyntheticEvent): void => event.stopPropagation();

/**
 * Whether the user is on the stack (pointer or keyboard focus): no toast runs
 * out meanwhile. Spread `engagement` on the stack's `root`, which also keeps the
 * dialog, menu or popover open under it open while a toast is used. Call `stay`
 * from a button that gives way to more toasts: the keyboard goes on with them.
 */
export function useStackEngaged(root: RefObject<HTMLElement | null>): {
  engaged: boolean;
  engagement: DOMAttributes<HTMLElement>;
  stay: () => void;
} {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  /** Where the user was before coming to the toasts with the keyboard. */
  const cameFrom = useRef<HTMLElement | null>(null);
  /** What last had the focus here, or in a menu one of the toasts opened over the page. */
  const held = useRef<EventTarget | null>(null);
  const staying = useRef(false);

  // After each commit: what had the focus may be on its way out with its toast,
  // or gone already, which no blur event tells. Back to where the user was.
  useLayoutEffect(() => {
    const next = staying.current && root.current?.querySelector<HTMLElement>(".toast-close");
    staying.current = false;
    const active = document.activeElement;
    if (!focused || (active === held.current && !active?.closest("[inert]"))) return;
    if (next) {
      next.focus();
      return;
    }
    setFocused(false);
    returnLostFocus(root.current, cameFrom.current);
  });

  // The DOM's own events: React's follow its tree, where the menu a toast opened
  // is still the toast, and miss the pointer when that menu closes under it.
  useEffect(() => {
    const stack = root.current;
    if (!stack) return;
    const enter = (event: PointerEvent): void => setHovered(event.pointerType === "mouse");
    const leave = (): void => setHovered(false);
    stack.addEventListener("pointerenter", enter);
    stack.addEventListener("pointerleave", leave);
    return () => {
      stack.removeEventListener("pointerenter", enter);
      stack.removeEventListener("pointerleave", leave);
    };
  }, [root]);

  const engagement = useMemo<DOMAttributes<HTMLElement>>(
    () => ({
      onFocus: ({ target, relatedTarget }) => {
        // `null` when the window comes back: the user was here already.
        if (relatedTarget instanceof HTMLElement && relatedTarget !== held.current) {
          cameFrom.current = relatedTarget;
        }
        held.current = target;
        setFocused(true);
      },
      onBlur: (event) => setFocused(event.currentTarget.contains(event.relatedTarget)),
      onPointerDown: keepInside,
      // A press on a button leaves the focus where the user was typing, and
      // never takes it out of the dialog that traps it.
      onMouseDown: (event) => {
        keepInside(event);
        if (event.target instanceof Element && event.target.closest("button")) {
          event.preventDefault();
        }
      },
    }),
    [],
  );
  const stay = useCallback(() => {
    staying.current = true;
  }, []);
  return { engaged: hovered || focused, engagement, stay };
}
