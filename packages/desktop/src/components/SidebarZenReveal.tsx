import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from "react";
import { SidebarContext, useSidebarCollapsed } from "@/components/SidebarContext";
import { useSuppressBrowserView } from "@/lib/browser-suppression";
import { HAS_MAC_WINDOW_CONTROLS } from "@/lib/mac-window-controls";
import { isRecordingShortcut } from "@/lib/shortcuts/recording";

const CLOSE_DELAY_MS = 200;
export const SidebarZenHiddenContext = createContext(false);

/** Keeps the desktop sidebar mounted as it moves between dock and overlay. */
export function SidebarZenReveal({
  enabled,
  width,
  children,
}: {
  enabled: boolean;
  width: number;
  children: ReactNode;
}): ReactNode {
  const docked = useSidebarCollapsed();
  const { shown, hide, onPointerEnter, onPointerLeave } = useEdgeReveal(enabled);
  useSuppressBrowserView(enabled && shown);
  const setCollapsed = useCallback(
    (collapsed: boolean): void => {
      if (collapsed) hide();
      else docked.setCollapsed(false);
    },
    [docked.setCollapsed, hide],
  );
  const floatingContext = useMemo(
    () => ({ collapsed: !shown, setCollapsed }),
    [setCollapsed, shown],
  );
  const hidden = enabled && !shown;

  return (
    <div
      data-sidebar-zen-reveal={enabled ? (shown ? "open" : "closed") : undefined}
      data-mac-controls={enabled && HAS_MAC_WINDOW_CONTROLS ? "" : undefined}
      className="h-full"
      style={enabled ? ({ "--zen-sidebar-width": `${width}px` } as CSSProperties) : undefined}
      onPointerEnter={enabled ? onPointerEnter : undefined}
      onPointerLeave={enabled ? onPointerLeave : undefined}
    >
      <div
        data-sidebar-zen-panel={enabled ? "" : undefined}
        data-slot={enabled ? "popover-content" : undefined}
        aria-hidden={hidden || undefined}
        inert={hidden || undefined}
        className={enabled ? "h-full shadow-2xl shadow-black/40" : "h-full"}
      >
        <SidebarContext.Provider value={enabled ? floatingContext : docked}>
          <SidebarZenHiddenContext.Provider value={hidden}>
            {children}
          </SidebarZenHiddenContext.Provider>
        </SidebarContext.Provider>
      </div>
    </div>
  );
}

function useEdgeReveal(enabled: boolean) {
  const [shown, setShown] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  if (!enabled && shown) setShown(false);

  const cancelClose = useCallback((): void => {
    clearTimeout(closeTimer.current);
    closeTimer.current = undefined;
  }, []);
  const hide = useCallback((): void => {
    cancelClose();
    setShown(false);
  }, [cancelClose]);

  const onPointerEnter = useCallback(
    (event: PointerEvent<HTMLDivElement>): void => {
      if (event.pointerType !== "mouse") return;
      cancelClose();
      // A portal on its way out can still receive pointer events. Only the
      // actual edge or panel can reveal Zen, but entering a portal holds it.
      if (
        event.buttons === 0 &&
        event.target instanceof Node &&
        event.currentTarget.contains(event.target)
      ) {
        setShown(true);
      }
    },
    [cancelClose],
  );
  const onPointerLeave = useCallback(
    (event: PointerEvent<HTMLDivElement>): void => {
      if (event.pointerType !== "mouse") return;
      cancelClose();
      // Leave room to cross the gap to a popover anchored in the sidebar.
      closeTimer.current = setTimeout(hide, CLOSE_DELAY_MS);
    },
    [cancelClose, hide],
  );

  useEffect(() => cancelClose, [cancelClose, enabled]);
  useEffect(() => {
    if (!enabled || !shown) return;
    const escape = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.key !== "Escape" || isRecordingShortcut()) return;
      event.preventDefault();
      hide();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [enabled, hide, shown]);

  return useMemo(
    () => ({ shown, hide, onPointerEnter, onPointerLeave }),
    [shown, hide, onPointerEnter, onPointerLeave],
  );
}
