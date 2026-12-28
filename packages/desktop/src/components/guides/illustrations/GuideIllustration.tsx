import { memo, type ComponentType, type ReactElement } from "react";
import type { GuideIllustrationId } from "@/lib/guides/guide-types";
import { cn } from "@/lib/utils";
import { AgentsComposeScene } from "./AgentsComposeScene";
import { AgentsGridsScene } from "./AgentsGridsScene";
import { AgentsLayoutScene } from "./AgentsLayoutScene";
import { WorktreeBranchScene } from "./WorktreeBranchScene";
import { WorktreeIsolationScene } from "./WorktreeIsolationScene";
import "./guide-illustrations.css";
import "./guide-keyframes.css";
import "./guide-scene-keyframes.css";

const SCENES: Record<GuideIllustrationId, ComponentType> = {
  "worktree-isolation": WorktreeIsolationScene,
  "worktree-branch": WorktreeBranchScene,
  "agents-grids": AgentsGridsScene,
  "agents-compose": AgentsComposeScene,
  "agents-layout": AgentsLayoutScene,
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
