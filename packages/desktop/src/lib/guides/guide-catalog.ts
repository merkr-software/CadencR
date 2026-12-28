import type { UiTranslator } from "@/lib/i18n/ui";
import { machines, phone } from "./catalog/devices-guides";
import { agentsGrids, forMe, rowDetails, steer, usageLimits } from "./catalog/follow-guides";
import { browser, reviewChanges, tabs } from "./catalog/review-guides";
import { council, modeModel, promptSyntax, worktrees } from "./catalog/start-guides";
import type { Guide, GuideGroupId, GuideId } from "./guide-types";

/** Past three steps, most people close a guide before its end. */
export const MAX_GUIDE_STEPS = 3;

/**
 * Every guide, in the order to learn them: the one that opens when several
 * could, the order of a tour, and that of each group's list.
 */
export const GUIDES: readonly Guide[] = [
  modeModel,
  worktrees,
  steer,
  forMe,
  reviewChanges,
  tabs,
  browser,
  promptSyntax,
  agentsGrids,
  council,
  machines,
  phone,
  usageLimits,
  rowDetails,
];

/** The headings of the list, in their order. */
export const GUIDE_GROUPS: readonly { id: GuideGroupId; label: (t: UiTranslator) => string }[] = [
  { id: "start", label: (t) => t("guides.groups.start", "Starting an agent") },
  { id: "follow", label: (t) => t("guides.groups.follow", "Following your agents") },
  { id: "review", label: (t) => t("guides.groups.review", "Checking their work") },
  { id: "devices", label: (t) => t("guides.groups.devices", "On your other devices") },
];

export function guideById(id: GuideId): Guide {
  const guide = GUIDES.find((candidate) => candidate.id === id);
  if (!guide) throw new Error(`Guide "${id}" is missing from the catalog`);
  return guide;
}
