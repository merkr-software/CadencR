import { useEffect, useRef, type RefObject } from "react";

export function useRevealActiveBrowserTab(
  activeTabId: string | null,
): RefObject<HTMLDivElement | null> {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const activeTab = scrollerRef.current?.querySelector<HTMLElement>("[aria-current='page']");
    activeTab?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeTabId]);
  return scrollerRef;
}
