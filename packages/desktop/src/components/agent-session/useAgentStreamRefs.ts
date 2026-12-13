import { useCallback, useMemo, useRef, type MutableRefObject, type Ref } from "react";
import type { VirtuosoHandle } from "react-virtuoso";

export type ScrollRef = (el: HTMLElement | null) => void;

/** The stream's own handles on its Virtuoso and scroller, forwarded to the caller's refs. */
export function useAgentStreamRefs(
  virtuosoRef: Ref<VirtuosoHandle> | undefined,
  scrollContainerRef: ScrollRef | undefined,
) {
  const localVirtuosoRef = useRef<VirtuosoHandle | null>(null);
  const scrollerElRef = useRef<HTMLElement | null>(null);
  const setVirtuoso = useCallback(
    (handle: VirtuosoHandle | null): void => {
      localVirtuosoRef.current = handle;
      if (typeof virtuosoRef === "function") virtuosoRef(handle);
      else if (virtuosoRef)
        (virtuosoRef as MutableRefObject<VirtuosoHandle | null>).current = handle;
    },
    [virtuosoRef],
  );
  const onScroller = useCallback(
    (element: HTMLElement | Window | null): void => {
      const scroller = element instanceof HTMLElement ? element : null;
      scrollerElRef.current = scroller;
      scrollContainerRef?.(scroller);
    },
    [scrollContainerRef],
  );
  return useMemo(
    () => ({ localVirtuosoRef, scrollerElRef, setVirtuoso, onScroller }),
    [onScroller, setVirtuoso],
  );
}
