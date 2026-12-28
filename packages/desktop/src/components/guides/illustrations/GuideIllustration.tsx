import { memo, type ComponentType, type ReactElement } from "react";
import type { GuideIllustrationId } from "@/lib/guides/guide-types";
import { cn } from "@/lib/utils";
import { AgentsComposeScene } from "./AgentsComposeScene";
import { AgentsGridsScene } from "./AgentsGridsScene";
import { AgentsLayoutScene } from "./AgentsLayoutScene";
import { BrowserAppScene } from "./BrowserAppScene";
import { BrowserCommentScene } from "./BrowserCommentScene";
import { CouncilDebateScene } from "./CouncilDebateScene";
import { CouncilRaceScene } from "./CouncilRaceScene";
import { ForMeScene } from "./ForMeScene";
import { GitChangesScene } from "./GitChangesScene";
import { GitCommentScene } from "./GitCommentScene";
import { GitShipScene } from "./GitShipScene";
import { MachinesPairScene } from "./MachinesPairScene";
import { MachinesRunScene } from "./MachinesRunScene";
import { ModeAutonomyScene } from "./ModeAutonomyScene";
import { ModelChoiceScene } from "./ModelChoiceScene";
import { PhoneFollowScene } from "./PhoneFollowScene";
import { PromptMentionsScene } from "./PromptMentionsScene";
import { PromptSkillsScene } from "./PromptSkillsScene";
import { RowDetailsScene } from "./RowDetailsScene";
import { SteerQueueScene } from "./SteerQueueScene";
import { TabsAutoLayoutScene } from "./TabsAutoLayoutScene";
import { TabsToolsScene } from "./TabsToolsScene";
import { UsageLimitsScene } from "./UsageLimitsScene";
import { WorktreeBranchScene } from "./WorktreeBranchScene";
import { WorktreeIsolationScene } from "./WorktreeIsolationScene";
import "./guide-illustrations.css";
import "./guide-keyframes.css";
import "./guide-scene-keyframes.css";
import "./scenes-prompt.css";
import "./scenes-start.css";
import "./scenes-council.css";
import "./scenes-follow.css";
import "./scenes-git.css";
import "./scenes-tools.css";
import "./scenes-devices.css";

const SCENES: Record<GuideIllustrationId, ComponentType> = {
  "worktree-isolation": WorktreeIsolationScene,
  "worktree-branch": WorktreeBranchScene,
  "agents-grids": AgentsGridsScene,
  "agents-compose": AgentsComposeScene,
  "agents-layout": AgentsLayoutScene,
  "mode-autonomy": ModeAutonomyScene,
  "model-choice": ModelChoiceScene,
  "prompt-mentions": PromptMentionsScene,
  "prompt-skills": PromptSkillsScene,
  "council-debate": CouncilDebateScene,
  "council-race": CouncilRaceScene,
  "steer-queue": SteerQueueScene,
  "for-me": ForMeScene,
  "row-details": RowDetailsScene,
  "usage-limits": UsageLimitsScene,
  "git-changes": GitChangesScene,
  "git-comment": GitCommentScene,
  "git-ship": GitShipScene,
  "tabs-tools": TabsToolsScene,
  "tabs-auto-layout": TabsAutoLayoutScene,
  "browser-app": BrowserAppScene,
  "browser-comment": BrowserCommentScene,
  "machines-pair": MachinesPairScene,
  "machines-run": MachinesRunScene,
  "phone-follow": PhoneFollowScene,
};

/**
 * The drawing of a guide's step. Decorative: the step's text says the same.
 * The markup is the last frame of the story and the loop only animates towards
 * it, so `still` and "animations off" both show it complete.
 */
export const GuideIllustration = memo(function GuideIllustration({
  id,
  still = false,
}: {
  id: GuideIllustrationId;
  /** No motion, heavier strokes and marks: the thumbnail of a list. */
  still?: boolean;
}): ReactElement {
  const Scene = SCENES[id];
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 296 132"
      data-illustration={id}
      className={cn(
        "guide-illu block aspect-[296/132] h-auto w-full rounded-md bg-(--surface-sunken)",
        still ? "guide-illu--still" : "guide-illu--animated",
        `guide-scene-${id}`,
      )}
    >
      <Scene />
    </svg>
  );
});
