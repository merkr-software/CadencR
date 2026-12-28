import type { UiTranslator } from "@/lib/i18n/ui";
import type { ShortcutId } from "@/lib/shortcuts/registry";

export type GuideId =
  | "mode-model"
  | "worktrees"
  | "steer"
  | "for-me"
  | "review-changes"
  | "tabs"
  | "browser"
  | "prompt-syntax"
  | "agents-grids"
  | "council"
  | "machines"
  | "phone"
  | "usage-limits"
  | "row-details";

/** What a guide is about: the headings of Settings → Guides. */
export type GuideGroupId = "start" | "follow" | "review" | "devices";

/**
 * Where the user is taken to play a guide (`useOpenGuide`). The conversation
 * places go to the last one opened. The sidebar shows on every page.
 */
export type GuidePlace =
  | "sidebar"
  | "agents"
  | "new-conversation"
  | "conversation"
  | "git"
  | "browser"
  | "machines"
  | "devices";

/**
 * The places a guide can hang on (`guideAnchor()`). One may show several times,
 * as rows do: the first in sight is taken.
 */
export type GuideAnchorId =
  | "composer.prompt"
  | "composer.mode"
  | "composer.model"
  | "composer.send"
  | "worktree.mode"
  | "worktree.branch"
  | "sidebar.for-me"
  | "sidebar.conversation"
  | "sidebar.limits"
  | "agents.grids"
  | "agents.compose"
  | "agents.layout"
  | "layout.tabs"
  | "layout.auto"
  | "git.views"
  | "git.file"
  | "git.actions"
  | "browser.address"
  | "browser.comment"
  | "machines.paired"
  | "machines.devices";

/** The drawings of the guides, one per step (`components/guides/illustrations/`). */
export type GuideIllustrationId =
  | "mode-autonomy"
  | "model-choice"
  | "worktree-isolation"
  | "worktree-branch"
  | "steer-queue"
  | "for-me"
  | "git-changes"
  | "git-comment"
  | "git-ship"
  | "tabs-tools"
  | "tabs-auto-layout"
  | "browser-app"
  | "browser-comment"
  | "prompt-mentions"
  | "prompt-skills"
  | "agents-grids"
  | "agents-compose"
  | "agents-layout"
  | "council-debate"
  | "council-race"
  | "machines-pair"
  | "machines-run"
  | "phone-follow"
  | "usage-limits"
  | "row-details";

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
  group: GuideGroupId;
  /** The screen that shows its anchors. */
  place: GuidePlace;
  /**
   * Written, never sent, in the conversation a replay starts, to show what the
   * guide is about. A guide that opens by itself leaves the draft alone.
   */
  draft?: string;
  steps: readonly GuideStep[];
  copy: (t: UiTranslator) => GuideCopy;
}

/** Who opened a guide: Cadencr at a first use, or the user from a list. */
export type GuideOrigin = "auto" | "user";
