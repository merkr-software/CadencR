import { useEffect, useState } from "react";
import { observeInRoot } from "@/hooks/useInViewport";
import { useSettledWorkspaceActive } from "@/components/workspace-pool/workspace-activity";
import { useGuideStore } from "@/stores/guide-store";
import type { GuideId } from "./guide-types";

/** While `active`, the concept of `id` is on screen: its guide may open there. */
export function useGuideMoment(id: GuideId, active: boolean): void {
  useEffect(() => {
    if (!active) return undefined;
    return useGuideStore.getState().enterMoment(id);
  }, [active, id]);
}

interface OnConversationPage {
  isOnConversationPage: boolean;
  /** On an element of the surface that asks. */
  ref: (element: HTMLElement | null) => void;
}

/**
 * Whether a piece of a conversation shows on the page of its own. The same
 * composer also sits in the panes of the Agents page, behind another tab, and
 * in conversations kept mounted while hidden.
 */
export function useOnConversationPage(): OnConversationPage {
  const [isShown, setIsShown] = useState(false);
  const [element, ref] = useState<HTMLElement | null>(null);
  const isWorkspaceActive = useSettledWorkspaceActive();
  useEffect(() => {
    if (!element) return undefined;
    // Looked up once in view: a tab's content is created apart, then put in its pane.
    const stop = observeInRoot(null, "0px", element, (isInView) =>
      setIsShown(isInView && element.closest("[data-agent-pane]") === null),
    );
    return () => {
      stop();
      setIsShown(false);
    };
  }, [element]);
  return { isOnConversationPage: isShown && isWorkspaceActive, ref };
}
