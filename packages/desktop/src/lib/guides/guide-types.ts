import type { UiTranslator } from "@/lib/i18n/ui";
import type { ShortcutId } from "@/lib/shortcuts/registry";

export type GuideId = "worktrees" | "agents-grids";

/** Where the user is taken to play a guide (`useOpenGuide`). */
export type GuidePlace = "agents" | "new-conversation";

/** The places a guide can hang on: each is one `guideAnchor()` in the interface. */
export type GuideAnchorId =
  | "worktree.mode"
  | "worktree.branch"
  | "agents.grids"
  | "agents.compose"
  | "agents.layout";

/** The drawings of the guides, one per step (`components/guides/illustrations/`). */
export type GuideIllustrationId =
  | "worktree-isolation"
  | "worktree-branch"
  | "agents-grids"
  | "agents-compose"
  | "agents-layout";

export interface GuideStepCopy {
  title: string;
  /** One or two sentences: a guide is read in passing. */
  body: string;
}

interface GuideStep {
  anchor: GuideAnchorId;
  illustration: GuideIllustrationId;
  /** Shown as a key hint beside the text. */
  shortcut?: ShortcutId;
  copy: (t: UiTranslator) => GuideStepCopy;
}

interface GuideCopy {
  title: string;
  /** What the user will learn, in the lists of guides. */
  description: string;
}

export interface Guide {
  id: GuideId;
  /**
   * The version that brought the concept, not the guide. Someone who used
   * Cadencr before it finds the guide; someone who already had the concept
   * never sees it by itself.
   */
  introducedIn: string;
  /** The screen that shows its anchors. */
  place: GuidePlace;
  steps: readonly GuideStep[];
  copy: (t: UiTranslator) => GuideCopy;
}

/** Who opened a guide: Cadencr at a first use, or the user from a list. */
export type GuideOrigin = "auto" | "user";
