import { memo, useCallback, useMemo, type ReactNode } from "react";
import type {
  DiffLineAnnotation,
  FileDiffMetadata,
  FileDiffOptions,
  HunkSeparators,
  SelectedLineRange,
} from "@pierre/diffs";
import { useVirtualizer } from "@pierre/diffs/react";
import { parseUnifiedDiff } from "@/lib/parse-unified-diff";
import type { PrThreadLine } from "@/lib/pr-review-threads";
import type { ThemeAppearance, ThemeId } from "@/lib/themes";
import { cn } from "@/lib/utils";

import type { ActiveWidget, CommentCallbacks, CommentLineData } from "./diff-comment-decorations";
import {
  buildLineAnnotations,
  getCommentTarget,
  renderAnnotation,
  type CommentAnnotationMetadata,
  type CommentSide,
} from "./patch-diff-annotations";
import { ensurePierreThemesRegistered, getPierreThemeName } from "./pierre-theme";
import { DIFF_LOOK, PierreDiff } from "./shared/PierreDiff";

export type PatchDiffMode = "unified" | "split";
export type PatchHunkSeparators = Exclude<HunkSeparators, "custom">;
export type { CommentSide };

export interface PatchDiffViewProps {
  patch: string;
  mode: PatchDiffMode;
  className?: string;
  commentLines?: CommentLineData[];
  /** Unresolved review threads the forge is hosting for this file. */
  remoteThreadLines?: PrThreadLine[];
  activeReviewThreadId?: string | null;
  selectedReviewThreadIds?: ReadonlySet<string>;
  onReviewThreadSelectedChange?: (threadId: string, selected: boolean) => void;
  activeWidget?: ActiveWidget | null;
  commentCallbacks?: CommentCallbacks;
  onAddComment?: (lineNumber: number, side: CommentSide) => void;
  themeAppearance: ThemeAppearance;
  themeId: ThemeId;
  collapsed?: boolean;
  focused?: boolean;
  disableFileHeader?: boolean;
  hunkSeparators?: PatchHunkSeparators;
  renderHeaderPrefix?: (fileDiff: FileDiffMetadata) => ReactNode;
  renderHeaderMetadata?: (fileDiff: FileDiffMetadata) => ReactNode;
}

interface RenderableFilePatch {
  stableKey: string;
  patch: string;
}

// Pierre's "+" gutter affordance is hover-driven (it follows `pointermove` and
// is torn down on `pointerleave`), so on touch it only flickers in during a
// scroll and a tap can never reach it. Where the pointer can't hover, a tap on a
// line synthesizes the hover so the "+" appears on that line and stays (the user
// then taps it) — preserving the desktop two-step instead of jumping straight
// into the comment form.
const CAN_HOVER = typeof window === "undefined" || window.matchMedia("(hover: hover)").matches;

function revealGutterUtility(numberElement: HTMLElement): void {
  const rect = numberElement.getBoundingClientRect();
  numberElement.dispatchEvent(
    new PointerEvent("pointermove", {
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
      bubbles: true,
      composed: true,
      pointerType: "touch",
    }),
  );
}

function getRenderableFilePatches(patch: string): RenderableFilePatch[] {
  const sections = parseUnifiedDiff(patch);
  if (sections.length === 0) {
    return [{ stableKey: "single", patch }];
  }

  return sections.flatMap((section, sectionIndex) =>
    section.hunks.map((filePatch, hunkIndex) => {
      const fileKey = `${sectionIndex}:${section.oldFileName}->${section.newFileName}:${hunkIndex}`;
      return { stableKey: fileKey, patch: filePatch };
    }),
  );
}

function hashPatchKey(patch: string): string {
  let hash = 0;
  for (let i = 0; i < patch.length; i++) {
    hash = Math.imul(31, hash) + patch.charCodeAt(i);
  }
  return hash.toString(36);
}

function usePatchLineAnnotations({
  commentLines,
  remoteThreadLines,
  activeReviewThreadId,
  selectedReviewThreadIds,
  onReviewThreadSelectedChange,
  activeWidget,
  commentCallbacks,
}: Pick<
  PatchDiffViewProps,
  | "commentLines"
  | "remoteThreadLines"
  | "activeReviewThreadId"
  | "selectedReviewThreadIds"
  | "onReviewThreadSelectedChange"
  | "activeWidget"
  | "commentCallbacks"
>): DiffLineAnnotation<CommentAnnotationMetadata>[] | undefined {
  return useMemo(
    () =>
      buildLineAnnotations({
        commentLines,
        remoteThreadLines,
        activeWidget,
        callbacks: commentCallbacks,
        activeReviewThreadId,
        selectedReviewThreadIds,
        onReviewThreadSelectedChange,
      }),
    [
      activeReviewThreadId,
      activeWidget,
      commentCallbacks,
      commentLines,
      onReviewThreadSelectedChange,
      remoteThreadLines,
      selectedReviewThreadIds,
    ],
  );
}

function PatchDiffViewImpl({
  patch,
  mode,
  className,
  commentLines,
  remoteThreadLines,
  activeReviewThreadId,
  selectedReviewThreadIds,
  onReviewThreadSelectedChange,
  activeWidget,
  commentCallbacks,
  onAddComment,
  themeAppearance,
  themeId,
  collapsed = false,
  focused = false,
  disableFileHeader = false,
  hunkSeparators = "metadata",
  renderHeaderPrefix,
  renderHeaderMetadata,
}: PatchDiffViewProps) {
  ensurePierreThemesRegistered();
  const virtualizer = useVirtualizer();
  const filePatches = useMemo(() => getRenderableFilePatches(patch), [patch]);
  const lineAnnotations = usePatchLineAnnotations({
    commentLines,
    remoteThreadLines,
    activeReviewThreadId,
    selectedReviewThreadIds,
    onReviewThreadSelectedChange,
    activeWidget,
    commentCallbacks,
  });
  const handleAddComment = useCallback(
    (range: SelectedLineRange): void => {
      const target = getCommentTarget(range);
      onAddComment?.(target.lineNumber, target.side);
    },
    [onAddComment],
  );

  const options = useMemo<FileDiffOptions<CommentAnnotationMetadata>>(
    () => ({
      ...DIFF_LOOK,
      diffStyle: mode,
      hunkSeparators,
      overflow: "scroll",
      theme: getPierreThemeName(themeId),
      themeType: themeAppearance,
      collapsed,
      disableFileHeader,
      enableGutterUtility: Boolean(onAddComment),
      onGutterUtilityClick: onAddComment ? handleAddComment : undefined,
      onLineClick:
        !CAN_HOVER && onAddComment ? (line) => revealGutterUtility(line.numberElement) : undefined,
    }),
    [
      mode,
      hunkSeparators,
      onAddComment,
      handleAddComment,
      themeAppearance,
      themeId,
      collapsed,
      disableFileHeader,
    ],
  );

  const diffClassName = cn(className, "group/patch-file", focused && "cadencr-patch-diff-focused");

  return (
    <>
      {filePatches.map((filePatch) => (
        <PierreDiff
          // Outside the Git virtualizer, remounting is still the safest way to
          // cancel Pierre's pending async highlight for an obsolete patch. In
          // the Git tab the stable instance is required for correct anchoring.
          key={
            virtualizer
              ? filePatch.stableKey
              : `${filePatch.stableKey}:${hashPatchKey(filePatch.patch)}`
          }
          patch={filePatch.patch}
          options={options}
          lineAnnotations={lineAnnotations}
          renderAnnotation={renderAnnotation}
          renderHeaderPrefix={renderHeaderPrefix}
          renderHeaderMetadata={renderHeaderMetadata}
          className={diffClassName}
        />
      ))}
    </>
  );
}

export const PatchDiffView = memo(PatchDiffViewImpl);
