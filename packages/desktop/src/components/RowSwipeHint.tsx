import { useEffect, useRef, useState, type ReactElement } from "react";
import { MoveLeftIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useDockedSidebar } from "@/hooks/useDockedSidebar";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useIsTouchDevice } from "@/hooks/useIsTouchDevice";
import { ROW_SWIPE_TRAY_SELECTOR } from "@/hooks/useRowSwipe";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useRowSwipeHintStore } from "@/stores/row-swipe-hint-store";

/** The drawer's slide (200 ms) and a beat to look at the list. */
const PEEK_DELAY_MS = 900;

/**
 * Teaches the swipe on the phone's list, which nothing else shows: a line
 * above the rows, and the first row's actions peeking out once. Both stop for
 * good once a row has been swiped open on this device, or the line closed. Not
 * in a docked sidebar, which stays open: the line would outlive the lesson.
 */
export function RowSwipeHint({ listShown }: { listShown: boolean }): ReactElement | null {
  const phone = useIsMobile();
  const docked = useDockedSidebar();
  const touch = useIsTouchDevice();
  const learned = useRowSwipeHintStore((state) => state.learned);
  const hasRows = useRowSwipeHintStore((state) => state.rows > 0);
  // Learned mid-swipe, the line stays until the list closes: leaving at once
  // would move the row, and the action it just revealed, under the finger.
  const [gone, setGone] = useState(learned);
  useEffect(() => {
    if (learned && !listShown) setGone(true);
  }, [learned, listShown]);
  if (!phone || docked || !touch || !hasRows || gone) return null;
  return (
    <RowSwipeHintLine
      peeks={listShown && !learned}
      onClose={() => {
        useRowSwipeHintStore.getState().learn();
        setGone(true);
      }}
    />
  );
}

function RowSwipeHintLine({
  peeks,
  onClose,
}: {
  peeks: boolean;
  onClose: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!peeks || useRowSwipeHintStore.getState().peeked) return undefined;
    let stop: (() => void) | undefined;
    const timer = setTimeout(() => {
      const list = ref.current?.closest("[data-sidebar-scroll]");
      const tray = list?.querySelector<HTMLElement>(ROW_SWIPE_TRAY_SELECTOR);
      if (!tray) return;
      useRowSwipeHintStore.getState().notePeek();
      stop = peek(tray);
    }, PEEK_DELAY_MS);
    return () => {
      clearTimeout(timer);
      stop?.();
    };
  }, [peeks]);
  return (
    <div
      ref={ref}
      data-row-swipe-hint
      className="mx-1 mb-1 flex shrink-0 items-center gap-2 rounded-lg bg-primary/[0.07] pl-3 text-xs text-foreground/85"
    >
      <MoveLeftIcon aria-hidden className="size-4 shrink-0 text-primary" />
      <p className="min-w-0 flex-1 py-2">
        {t(
          "phone.swipeHint.text",
          "Swipe a conversation left to pin or archive it. Hold it for more.",
        )}
      </p>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t("phone.swipeHint.close", "Close this tip")}
        onClick={onClose}
        className="size-11 shrink-0 text-muted-foreground"
      >
        <XIcon className="size-4" />
      </Button>
    </div>
  );
}

/**
 * Slides `tray` a little into view and back (`sidebar-phone.css`). A touch
 * ends it: the finger's own swipe takes over.
 */
function peek(tray: HTMLElement): () => void {
  const stop = (): void => {
    delete tray.dataset.peek;
    tray.removeEventListener("animationend", stop);
    document.removeEventListener("touchstart", stop, { capture: true });
  };
  tray.addEventListener("animationend", stop);
  document.addEventListener("touchstart", stop, { capture: true, passive: true });
  tray.dataset.peek = "";
  return stop;
}
