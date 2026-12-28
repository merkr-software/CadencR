import { useEffect } from "react";
import { useGuideStore } from "@/stores/guide-store";
import type { GuideId } from "./guide-types";

/** While `active`, the concept of `id` is on screen: its guide may open there. */
export function useGuideMoment(id: GuideId, active: boolean): void {
  useEffect(() => {
    if (!active) return undefined;
    return useGuideStore.getState().enterMoment(id);
  }, [active, id]);
}
