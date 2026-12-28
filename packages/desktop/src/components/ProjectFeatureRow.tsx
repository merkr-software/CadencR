import type { FeatureNavigate } from "@/lib/feature-focus-handoff";
import {
  memo,
  useCallback,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import type { AllocatedPort, Feature, FeatureWorktreeInfo } from "@/api/generated";
import { ProjectFeatureContextMenu } from "@/components/ProjectFeatureContextMenu";
import { FeatureRowActions, type FeatureLabelEditing } from "@/components/ProjectFeatureRowParts";
import { FeatureHierarchyGutter } from "@/components/FeatureHierarchyGutter";
import { FeatureRowBody } from "@/components/FeatureRowBody";
import type { RowFacts } from "@/components/row-details/RowDetails";
import { ConversationRowSurface } from "@/components/row-details/ConversationRowSurface";
import { useNavShortcutHint } from "@/hooks/useNavShortcutHints";
import {
  useProjectFeatureRowState,
  type ProjectFeatureRowState,
} from "@/hooks/useProjectFeatureRowState";
import { useOpenFeaturePort } from "@/hooks/useOpenFeaturePort";
import { useOpenFeaturePr } from "@/hooks/useOpenFeaturePr";
import { useSidebarRowActionListener } from "@/hooks/useSidebarRowActionListener";
import { useLabelEditAfterMenu } from "@/hooks/useRowLabelEditor";
import { useRowReorder } from "@/hooks/useRowReorder";
import { useFeatureRowSwipe } from "@/components/useFeatureRowSwipe";
import { guideAnchor } from "@/lib/guides/guide-anchor";
import { useGuideMoment } from "@/lib/guides/useGuideMoment";

const ROW_KEYDOWN_IGNORED_SELECTOR = [
  "input",
  "textarea",
  "select",
  "button",
  '[contenteditable="true"]',
  '[role="textbox"]',
  '[role="combobox"]',
  "[data-ignore-feature-row-keydown]",
].join(", ");

interface ProjectFeatureRowProps {
  feature: Feature;
  projectId: number;
  /** A boolean, not the active id: a conversation switch re-renders only the two rows it flips. */
  isActive: boolean;
  liveTitle: string | undefined;
  isAutoNaming: boolean;
  /** True when the feature has a worktree recorded in feature settings (icon). */
  hasWorktree: boolean;
  /** True only when the worktree directory still exists on disk (stats query). */
  hasLiveWorktree: boolean;
  worktree: FeatureWorktreeInfo | undefined;
  shellCount: number;
  browserCount: number;
  downloadCount: number;
  /** Ports this conversation's own terminal/agent processes are listening on. */
  ports: readonly AllocatedPort[];
  labelEditor: FeatureLabelEditing | undefined;
  onNavigate: FeatureNavigate;
  onStartLabelEdit: (feature: Feature) => void;
  onArchiveOrDelete: (featureId: number) => void;
  onUnarchive: (featureId: number) => void;
  onTogglePin: (featureId: number, pinned: boolean) => void;
  onCloseActivity: (
    featureId: number,
    shellCount: number,
    browserCount: number,
    downloadCount: number,
  ) => void;
  /** Expand/collapse twisty rendered by FeatureSubtree. */
  hierarchyControl?: ReactNode;
  /** Zero-based nesting depth; indentation stays inside the full-width row. */
  hierarchyDepth?: number;
  /** Children folded under this row (collapsed subtree); it signals their state. */
  hiddenDescendantIds?: readonly number[];
}

/** What the row knows of its conversation: what it shows, and what its details tell in full. */
function projectRowFacts(
  props: ProjectFeatureRowProps,
  { attention, prStatus, gitStats, runningSubagentCount }: ProjectFeatureRowState,
): RowFacts {
  const { feature, liveTitle, worktree, shellCount, browserCount, downloadCount, ports } = props;
  return {
    feature,
    liveTitle,
    worktree,
    attention,
    prStatus,
    gitStats,
    runningSubagentCount,
    shellCount,
    browserCount,
    downloadCount,
    ports,
  };
}

interface FeatureRowDetailsProps {
  props: ProjectFeatureRowProps;
  state: ProjectFeatureRowState;
  onOpenConversation: () => void;
  onOpenPort: (port: number) => void;
  onOpenPr: (prNumber: number | null) => void;
  badgeRef: RefObject<HTMLSpanElement | null>;
  /** Off where the row swipes (phone, touch): its tray carries Pin and Archive. */
  showHoverActions: boolean;
}

function FeatureRowDetails({
  props,
  state,
  onOpenConversation,
  onOpenPort,
  onOpenPr,
  badgeRef,
  showHoverActions,
}: FeatureRowDetailsProps): ReactElement {
  const { feature, isAutoNaming, hasWorktree, labelEditor, onTogglePin, onArchiveOrDelete } = props;
  return (
    <FeatureRowBody
      {...projectRowFacts(props, state)}
      isAutoNaming={isAutoNaming}
      isArchived={state.isArchived}
      hasWorktree={hasWorktree}
      isActive={state.isActive}
      badgeRef={badgeRef}
      onOpenConversation={onOpenConversation}
      actions={
        showHoverActions ? (
          <FeatureRowActions
            featureId={feature.id}
            isArchived={state.isArchived}
            isPinned={state.isPinned}
            onTogglePin={onTogglePin}
            onArchiveOrDelete={onArchiveOrDelete}
          />
        ) : undefined
      }
      labelEditor={labelEditor}
      onOpenPort={onOpenPort}
      onOpenPr={onOpenPr}
    />
  );
}

interface FeatureRowMenuProps {
  props: ProjectFeatureRowProps;
  state: ProjectFeatureRowState;
  onStartLabelEditAfterMenuClose: () => void;
}

function FeatureRowMenu({
  props,
  state,
  onStartLabelEditAfterMenuClose,
}: FeatureRowMenuProps): ReactElement {
  const {
    feature,
    liveTitle,
    worktree,
    shellCount,
    browserCount,
    downloadCount,
    onNavigate,
    onTogglePin,
    onCloseActivity,
    onUnarchive,
    onArchiveOrDelete,
  } = props;
  return (
    <ProjectFeatureContextMenu
      feature={feature}
      liveTitle={liveTitle}
      worktree={worktree}
      pullRequest={state.prStatus?.pr}
      isArchived={state.isArchived}
      isPinned={state.isPinned}
      hasActivity={shellCount > 0 || browserCount > 0 || downloadCount > 0}
      shellCount={shellCount}
      browserCount={browserCount}
      downloadCount={downloadCount}
      onNavigate={onNavigate}
      onTogglePin={onTogglePin}
      onStartLabelEditAfterMenuClose={onStartLabelEditAfterMenuClose}
      onCloseActivity={onCloseActivity}
      onUnarchive={onUnarchive}
      onArchiveOrDelete={onArchiveOrDelete}
    />
  );
}

/**
 * Memoized: rendered N times per project in the sidebar. A parent update
 * (label edit, project rename) must not re-render every row. The parent
 * passes stable callback refs, so default shallow-prop comparison is sufficient.
 */
export const ProjectFeatureRow = memo(function ProjectFeatureRow(
  props: ProjectFeatureRowProps,
): ReactElement {
  const {
    feature,
    projectId,
    isActive,
    hasLiveWorktree,
    onNavigate,
    onStartLabelEdit,
    hierarchyControl,
    hierarchyDepth = 0,
    hiddenDescendantIds,
  } = props;
  const labelEdit = useLabelEditAfterMenu(() => onStartLabelEdit(feature));
  const state = useProjectFeatureRowState(
    feature,
    projectId,
    isActive,
    hasLiveWorktree,
    hiddenDescendantIds,
  );
  const { navRef, badgeRef } = useNavShortcutHint<HTMLDivElement>();
  const handleOpenConversation = useCallback((): void => {
    onNavigate(feature);
  }, [feature, onNavigate]);

  const handleOpenPort = useOpenFeaturePort(feature, onNavigate);
  const handleOpenPr = useOpenFeaturePr(feature, onNavigate);
  useSidebarRowActionListener(navRef, {
    label: () => onStartLabelEdit(feature),
    archive: () => props.onArchiveOrDelete(feature.id),
    pin: state.isArchived ? undefined : () => props.onTogglePin(feature.id, !state.isPinned),
  });
  const reorder = useRowReorder(navRef, feature.id, props.labelEditor !== undefined);
  const swipe = useProjectRowSwipe(navRef, props, state);
  // One row is enough to say that there are conversations to hover.
  useGuideMoment("row-details", state.isActive);

  return (
    <ConversationRowSurface
      rowRef={navRef}
      editing={props.labelEditor !== undefined}
      details={{
        ...projectRowFacts(props, state),
        onOpenPort: handleOpenPort,
        onOpenPr: handleOpenPr,
      }}
      menu={
        <FeatureRowMenu
          props={props}
          state={state}
          onStartLabelEditAfterMenuClose={labelEdit.request}
        />
      }
      onOpenConversation={handleOpenConversation}
      onCloseAutoFocus={labelEdit.onCloseAutoFocus}
    >
      <div
        ref={navRef}
        role="button"
        tabIndex={0}
        data-nav-item
        data-nav-type="feature"
        {...guideAnchor("sidebar.conversation")}
        data-nav-id={String(feature.id)}
        data-nav-project-id={String(projectId)}
        data-feature-depth={hierarchyDepth}
        data-sidebar-pointed={state.isPointed || undefined}
        {...reorder}
        {...swipe.rowProps}
        className={`sidebar-row group/feature relative flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 outline-none transition-colors hover:bg-sidebar-accent ${
          state.isActive ? "bg-sidebar-accent" : ""
        } ${state.isArchived ? "opacity-50" : ""}`}
        onClick={(e) => {
          if (state.isActive || e.detail > 1) return;
          onNavigate(feature);
        }}
        onMouseEnter={state.prefetchFeature}
        onFocus={state.prefetchFeature}
        onMouseLeave={state.prefetchFeature.cancel}
        onBlur={state.prefetchFeature.cancel}
        onKeyDown={(e) => openFeatureRowOnKey(e, () => onNavigate(feature))}
      >
        <FeatureHierarchyGutter depth={hierarchyDepth}>{hierarchyControl}</FeatureHierarchyGutter>

        <FeatureRowDetails
          props={props}
          state={state}
          onOpenConversation={handleOpenConversation}
          onOpenPort={handleOpenPort}
          onOpenPr={handleOpenPr}
          badgeRef={badgeRef}
          showHoverActions={!swipe.swipes}
        />
        {swipe.tray}
      </div>
    </ConversationRowSurface>
  );
});

/** The row's swipe actions (phone layout, touch): the ones its hover buttons run elsewhere. */
function useProjectRowSwipe(
  navRef: RefObject<HTMLDivElement | null>,
  props: ProjectFeatureRowProps,
  state: ProjectFeatureRowState,
): ReturnType<typeof useFeatureRowSwipe> {
  const { feature, liveTitle, onTogglePin, onArchiveOrDelete, onUnarchive } = props;
  return useFeatureRowSwipe(navRef, {
    featureId: feature.id,
    title: liveTitle ?? feature.title,
    isArchived: state.isArchived,
    isPinned: state.isPinned,
    onTogglePin,
    onArchiveOrDelete: () => onArchiveOrDelete(feature.id),
    onUnarchive,
  });
}

export function shouldIgnoreFeatureRowKeyDown(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest(ROW_KEYDOWN_IGNORED_SELECTOR) !== null;
}

/** Enter or Space on a conversation row (not on a control inside it) opens it. */
export function openFeatureRowOnKey(event: ReactKeyboardEvent, open: () => void): void {
  if (shouldIgnoreFeatureRowKeyDown(event.target)) return;
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  open();
}
