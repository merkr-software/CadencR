import type { ReactElement } from "react";
import { useGuideMoment, useOnConversationPage } from "@/lib/guides/useGuideMoment";
import type { GuideId } from "@/lib/guides/guide-types";

/**
 * Says the concept of `id` is on screen while the element this sits in is, on
 * the page of its conversation. A leaf of its own: what it follows re-renders
 * nothing around it.
 */
export function GuideMoment({ id }: { id: GuideId }): ReactElement {
  const { isOnConversationPage, ref } = useOnConversationPage();
  useGuideMoment(id, isOnConversationPage);
  return <span ref={ref} aria-hidden className="absolute size-0" />;
}
