import type { FeatureNavigate } from "@/lib/feature-focus-handoff";
import { useUiTranslation } from "@/lib/i18n/ui";
import { memo, useCallback, type ReactElement, type ReactNode, type RefObject } from "react";
import { PinOffIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useNavShortcutHint } from "@/hooks/useNavShortcutHints";
import { ProjectBadge } from "@/components/ProjectBadge";
import { ProjectFeatureContextMenu } from "@/components/ProjectFeatureContextMenu";
import {
  useSidebarRowActions,
  type SidebarRowActions,
} from "@/components/SidebarRowActionsProvider";
import { useFeatureTitle } from "@/hooks/useFeatureTitle";
import { useOpenFeaturePort } from "@/hooks/useOpenFeaturePort";
import { useOpenFeaturePr } from "@/hooks/useOpenFeaturePr";
import { useLabelEditAfterMenu, useRowLabelEditor } from "@/hooks/useRowLabelEditor";
import { useSidebarRowActionListener } from "@/hooks/useSidebarRowActionListener";
import { useRowReorder, type RowReorderProps } from "@/hooks/useRowReorder";
import {
  useProjectFeatureRowState,
  type ProjectFeatureRowState,
} from "@/hooks/useProjectFeatureRowState";
import { NO_PORTS } from "@/hooks/useFeaturePorts";
import { useBrowserStore } from "@/stores/browser-store";
import { openFeatureRowOnKey } from "@/components/ProjectFeatureRow";
import { FeatureRowBody } from "@/components/FeatureRowBody";
import type { RowDetailsProps, RowFacts } from "@/components/row-details/RowDetails";
import { ConversationRowSurface } from "@/components/row-details/ConversationRowSurface";
import { RowDetailsPopover } from "@/components/row-details/RowDetailsPopover";
import { SidebarForMeDoneAction } from "@/components/SidebarForMeDoneAction";
import { useCrossProjectRowSwipe } from "@/components/useFeatureRowSwipe";
import type { AllocatedPort, Feature, FeatureWorktreeInfo } from "@/api/generated";
import type { NextActionKind } from "@/lib/next-actions";
import { guideAnchor } from "@/lib/guides/guide-anchor";
import { useGuideMoment } from "@/lib/guides/useGuideMoment";

interface PinnedConversationRowProps {
  feature: Feature;
  /** A boolean, not the active id: a conversation switch re-renders only the two rows it flips. */
  isActive: boolean;
  /** Ports this conversation's own processes are listening on. */
  ports?: readonly AllocatedPort[];
  shellCount?: number;
  hasLiveWorktree?: boolean;
  worktree?: FeatureWorktreeInfo;
  onNavigate: FeatureNavigate;
  /** Pinned rows offer unpinning on hover; other cross-project rows (For me) don't. */
  showUnpin?: boolean;
  /** "For me" rows name what to do next under their title. */
  nextAction?: NextActionKind;
}

/**
 * A conversation row outside its project: Pinned, the blocks above the project
 * list (For me, In progress, Recent) and the cross-project lists (lenses,
 * views). It shows the same title and meta line as {@link ProjectFeatureRow}
 * (label, diff, PR, shells, ports) and offers the same context menu and row
 * shortcuts, so a conversation reads and acts the same wherever it appears.
 * The project color dot is the cross-project recognition cue (rows from
 * different projects sit together here). Memoized + self-subscribed to its own
 * live title/status via narrow per-feature selectors, so a WS push for one
 * conversation re-renders only that row, not the whole section. The parent
 * passes stable callbacks.
 */
export const PinnedConversationRow = memo(function PinnedConversationRow({
  feature,
  isActive,
  ports = NO_PORTS,
  shellCount = 0,
  hasLiveWorktree = false,
  worktree,
  onNavigate,
  showUnpin = false,
  nextAction,
}: PinnedConversationRowProps): ReactElement {
  const { navRef, badgeRef } = useNavShortcutHint<HTMLDivElement>();
  const { title: liveTitle, isAutoNaming } = useFeatureTitle(feature.id);
  const state = useProjectFeatureRowState(feature, feature.project_id, isActive, hasLiveWorktree);
  const { prefetchFeature } = state;
  // One row is enough to say that there are conversations to hover.
  useGuideMoment("row-details", isActive);
  const facts = useCrossProjectRowFacts(
    { feature, liveTitle: liveTitle ?? undefined, worktree, shellCount, ports },
    state,
    onNavigate,
  );
  const actions = useSidebarRowActions();
  const label = useRowLabelEditor();
  const reorder = useCrossProjectRowControls(navRef, actions, feature, state, label);
  const handleOpenConversation = useCallback(() => onNavigate(feature), [feature, onNavigate]);
  const swipe = useCrossProjectRowSwipe(navRef, actions, feature, nextAction, liveTitle);

  return (
    <CrossProjectRowSurface
      rowRef={navRef}
      actions={actions}
      facts={facts}
      state={state}
      editing={label.editingFeatureId === feature.id}
      onNavigate={onNavigate}
      onStartLabelEdit={() => label.start(feature)}
    >
      <div
        ref={navRef}
        role="button"
        tabIndex={0}
        data-nav-item
        data-nav-type="feature"
        {...guideAnchor("sidebar.conversation")}
        data-nav-id={String(feature.id)}
        data-nav-project-id={String(feature.project_id)}
        data-sidebar-pointed={state.isPointed || undefined}
        {...reorder}
        {...swipe.rowProps}
        className={`sidebar-row group/pinned relative flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md pl-2 pr-1.5 outline-none transition-colors hover:bg-sidebar-accent ${
          isActive ? "bg-sidebar-accent" : ""
        }`}
        onClick={(e) => {
          if (isActive || e.detail > 1) return;
          onNavigate(feature);
        }}
        onMouseEnter={prefetchFeature}
        onFocus={prefetchFeature}
        onMouseLeave={prefetchFeature.cancel}
        onBlur={prefetchFeature.cancel}
        onKeyDown={(e) => openFeatureRowOnKey(e, handleOpenConversation)}
      >
        {/* Pinned to the title line's height so it stays beside the title when the meta line shows. */}
        <span className="flex h-6 shrink-0 items-center self-start">
          <ProjectBadge projectId={feature.project_id} />
        </span>

        <FeatureRowBody
          {...facts}
          isAutoNaming={isAutoNaming}
          isArchived={false}
          hasWorktree={hasLiveWorktree}
          isActive={isActive}
          badgeRef={badgeRef}
          onOpenConversation={handleOpenConversation}
          actions={
            swipe.swipes ? undefined : rowHoverAction(feature.id, nextAction, showUnpin, actions)
          }
          nextAction={nextAction}
          labelEditor={label.editorFor(feature)}
        />
        {swipe.tray}
      </div>
    </CrossProjectRowSurface>
  );
});

/** What the row knows of its conversation, for its body and its details, with what they open. */
function useCrossProjectRowFacts(
  known: Pick<RowFacts, "feature" | "liveTitle" | "worktree" | "shellCount" | "ports">,
  { attention, prStatus, gitStats, runningSubagentCount }: ProjectFeatureRowState,
  onNavigate: FeatureNavigate,
): Omit<RowDetailsProps, "titleId"> {
  const { feature } = known;
  return {
    ...known,
    attention,
    prStatus,
    gitStats,
    runningSubagentCount,
    browserCount: useBrowserStore((store) => store.countsByScope[feature.id] ?? 0),
    downloadCount: useBrowserStore((store) => store.activeDownloadCountsByScope[feature.id] ?? 0),
    onOpenPort: useOpenFeaturePort(feature, onNavigate),
    onOpenPr: useOpenFeaturePr(feature, onNavigate),
  };
}

/** The row's hover action: "done" for a For me entry, else unpin where offered. */
function rowHoverAction(
  featureId: number,
  nextAction: PinnedConversationRowProps["nextAction"],
  showUnpin: boolean,
  actions: ReturnType<typeof useSidebarRowActions>,
): ReactNode {
  if (nextAction) return <SidebarForMeDoneAction featureId={featureId} kind={nextAction} />;
  return (
    showUnpin && actions && <UnpinAction onUnpin={() => actions.togglePin(featureId, false)} />
  );
}

/**
 * The row shortcuts (pin, archive, label) through the sidebar's row actions,
 * plus the drag props that reorder the row inside its list (none while its
 * label editor is open).
 */
function useCrossProjectRowControls(
  rowRef: RefObject<HTMLDivElement | null>,
  actions: SidebarRowActions | null,
  feature: Feature,
  state: Pick<ProjectFeatureRowState, "isArchived" | "isPinned">,
  label: ReturnType<typeof useRowLabelEditor>,
): RowReorderProps {
  useSidebarRowActionListener(rowRef, {
    label: actions ? () => label.start(feature) : undefined,
    archive: actions ? () => actions.archiveOrDelete(feature) : undefined,
    pin:
      actions && !state.isArchived
        ? () => actions.togglePin(feature.id, !state.isPinned)
        : undefined,
  });
  return useRowReorder(rowRef, feature.id, label.editingFeatureId === feature.id);
}

interface CrossProjectRowSurfaceProps {
  rowRef: RefObject<HTMLElement | null>;
  actions: SidebarRowActions | null;
  facts: RowDetailsProps;
  state: Pick<ProjectFeatureRowState, "prStatus" | "isArchived" | "isPinned">;
  editing: boolean;
  onNavigate: FeatureNavigate;
  onStartLabelEdit: () => void;
  children: ReactElement;
}

/**
 * The project row's details and context menu on a row outside its project. Rows
 * rendered outside the sidebar (no actions to run) have no menu.
 */
function CrossProjectRowSurface({
  rowRef,
  actions,
  facts,
  state,
  editing,
  onNavigate,
  onStartLabelEdit,
  children,
}: CrossProjectRowSurfaceProps): ReactNode {
  const labelEdit = useLabelEditAfterMenu(onStartLabelEdit);
  if (!actions) {
    return (
      <>
        {children}
        <RowDetailsPopover rowRef={rowRef} disabled={editing} {...facts} />
      </>
    );
  }
  const { feature, shellCount, browserCount, downloadCount } = facts;
  return (
    <ConversationRowSurface
      rowRef={rowRef}
      details={facts}
      editing={editing}
      onOpenConversation={() => onNavigate(feature)}
      onCloseAutoFocus={labelEdit.onCloseAutoFocus}
      menu={
        <ProjectFeatureContextMenu
          feature={feature}
          liveTitle={facts.liveTitle}
          worktree={facts.worktree}
          pullRequest={state.prStatus?.pr}
          isArchived={state.isArchived}
          isPinned={state.isPinned}
          hasActivity={shellCount > 0 || browserCount > 0 || downloadCount > 0}
          shellCount={shellCount}
          browserCount={browserCount}
          downloadCount={downloadCount}
          onNavigate={onNavigate}
          onTogglePin={actions.togglePin}
          onStartLabelEditAfterMenuClose={labelEdit.request}
          onCloseActivity={(featureId, shells, browsers, downloads) =>
            actions.closeActivity({
              projectId: feature.project_id,
              featureId,
              shellCount: shells,
              browserCount: browsers,
              downloadCount: downloads,
            })
          }
          onUnarchive={actions.unarchive}
          onArchiveOrDelete={() => actions.archiveOrDelete(feature)}
        />
      }
    >
      {children}
    </ConversationRowSurface>
  );
}

function UnpinAction({ onUnpin }: { onUnpin: () => void }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <span className="sidebar-row-actions">
      <Button
        size="sm"
        variant="ghost"
        aria-pressed={true}
        className="size-6 shrink-0 p-0 text-foreground transition-none hover:text-foreground"
        onClick={(e) => {
          e.stopPropagation();
          onUnpin();
        }}
      >
        <PinOffIcon className="size-3.5" />
        <span className="sr-only">{t("sidebar.row.unpin", "Unpin")}</span>
      </Button>
    </span>
  );
}
