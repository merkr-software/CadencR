export const META_BAR_CHIP =
  "inline-flex h-8 items-center gap-1 rounded-md px-2.5 text-[11px] font-medium transition-colors";

export const AUTO_SCROLL_ACTIVE_CHIP =
  "bg-[var(--acc-green)]/15 text-[var(--acc-green)] hover:bg-[var(--acc-green)]/25";

export const WORKTREE_ACTIVE_CHIP =
  "bg-[var(--chip-worktree-bg)] text-[var(--chip-worktree-fg)] hover:bg-[var(--chip-worktree-bg-hover)]";

export const REVIEW_CHANGES_CHIP =
  "bg-[var(--acc-orange)]/15 text-[var(--acc-orange)] hover:bg-[var(--acc-orange)]/25";

// Segmented worktree chip (Branch picker + Mode picker). Mirrors `MODEL_GROUP`
// / `MODEL_SEGMENT` so the halves render as a single chip with a hairline
// divider — same height, same border, no gap. Shared by the branch picker and
// the mode picker so the two segments stay visually identical.
//
// `min-w-0` lets a squeezed chip's shrink pressure reach the label's
// `SlidingText` wrapper (which slides the text) instead of the group clipping
// the segment.
export const WORKTREE_GROUP =
  "inline-flex h-8 items-stretch rounded-md border border-border bg-muted/40 text-[11px] font-medium shadow-sm overflow-hidden";
export const WORKTREE_SEGMENT =
  "inline-flex h-full min-w-0 items-center gap-1.5 px-2.5 transition-colors text-foreground hover:bg-accent";
export const WORKTREE_SEGMENT_ACTIVE =
  "inline-flex h-full min-w-0 items-center gap-1.5 px-2.5 transition-colors bg-[var(--chip-worktree-bg)] text-[var(--chip-worktree-fg)] hover:bg-[var(--chip-worktree-bg-hover)]";
/** A segment's tooltip wrapper: it squeezes like the segment, and has no box of
 *  its own on phone, where the manifest's tokens wrap with the sentence. */
export const WORKTREE_SEGMENT_TOOLTIP = "min-w-0 phone:contents";

// Manifest variant — the same two pickers rendered as inline tokens of the
// composer's launch sentence ("in a new worktree from main"): no chip chrome,
// worktree modes keep their cyan ink. On phone the group dissolves into the
// sentence, so a long branch name wraps to a line of its own.
export const WORKTREE_MANIFEST_GROUP = "inline-flex min-w-0 items-center gap-0.5 phone:contents";
// There a token is 32px tall with a 44px target; `LAUNCH_SENTENCE_CLASS` leaves
// the gap between wrapped lines that keeps those targets from overlapping.
const MANIFEST_SEGMENT_BASE =
  "inline-flex h-6 min-w-0 items-center gap-1 rounded-md px-1.5 text-[12px] font-medium transition-colors phone:h-8 phone:hit-area";
export const WORKTREE_MANIFEST_SEGMENT = `${MANIFEST_SEGMENT_BASE} text-foreground hover:bg-muted data-[state=open]:bg-muted`;
export const WORKTREE_MANIFEST_SEGMENT_ACTIVE = `${MANIFEST_SEGMENT_BASE} text-[var(--chip-worktree-fg)] hover:bg-[var(--chip-worktree-bg)] data-[state=open]:bg-[var(--chip-worktree-bg)]`;
export const LAUNCH_SENTENCE_CLASS =
  "mx-1.5 flex flex-wrap items-center gap-x-1 gap-y-1 border-b border-border/60 px-1.5 pt-2 pb-2 text-[12px] text-muted-foreground phone:gap-y-3 phone:pt-1.5";
