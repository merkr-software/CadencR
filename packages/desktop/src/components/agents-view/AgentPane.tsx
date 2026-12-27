import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type RefObject,
} from "react";
import type { Feature, Project } from "@/api/generated";
import { isInteractiveTarget } from "@/components/agent-prompt-focus";
import { WebSocketSessionFeatureBlock } from "@/components/WebSocketSessionFeatureBlock";
import { Skeleton } from "@/components/ui/skeleton";
import {
  WorkspaceActivityProvider,
  createWorkspaceActivity,
  type WorkspaceActivity,
} from "@/components/workspace-pool/workspace-activity";
import { ResolvedModelProvider } from "@/contexts/ResolvedModelContext";
import { useFeatureAttention } from "@/hooks/useFeatureAttention";
import { animationsDisabled } from "@/lib/animations/animations-disabled";
import { PANE_GAP, type PaneRect } from "@/lib/agents-view/pane-geometry";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { wsSessionIdFromFeature } from "@/lib/ws-session-id";
import { AgentPaneActions, AgentPaneTitle } from "./AgentPaneHeader";
import { holdComposer, keepMenuComposerOpen } from "./composer-press";
import type { AgentsActions } from "./useAgentsActions";
import { useParkedPointer } from "./useParkedPointer";

const GLIDE_MS = 200;
const TITLE_LINE = "[data-pane-tab-strip], [data-agent-pane-title]";

export interface AgentPaneProps {
  feature: Feature;
  project: Project;
  rect: PaneRect;
  isActive: boolean;
  isInView: boolean;
  isZoomed: boolean;
  /** Another pane is enlarged over this one. */
  isCovered: boolean;
  isLead: boolean;
  /** A lead pane is on screen. */
  hasLead: boolean;
  /** It holds its conversation: in view, or close enough to it. */
  isLive: boolean;
  /** Just created here: the user is about to write to it. */
  isNew: boolean;
  isDragged: boolean;
  isDropTarget: boolean;
  actions: AgentsActions;
  onTitlePointerDown: (event: ReactPointerEvent<HTMLElement>, id: number) => void;
}

/**
 * One agent on the strip: a frame at its place, and the conversation in it.
 * The frame alone follows a drag or a resize; the conversation re-renders for
 * neither.
 */
export const AgentPane = memo(function AgentPane(props: AgentPaneProps): ReactElement {
  const { feature, project, rect, isActive, isInView, isZoomed, isLead, isLive, actions } = props;
  const { id } = feature;
  const frameRef = useRef<HTMLElement>(null);
  useGlide(frameRef, rect, isZoomed);
  const activate = useCallback((): void => actions.activate(id), [actions, id]);
  const parkPointer = useParkedPointer(frameRef);
  const read = useCallback((): void => actions.markRead(id), [actions, id]);
  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>): void => {
      if (event.target instanceof Element && event.target.closest(TITLE_LINE)) {
        props.onTitlePointerDown(event, id);
      }
    },
    [id, props.onTitlePointerDown],
  );
  const canLead = props.hasLead && !isLead;
  const activity = useShownActivity(isActive || (isInView && !props.isCovered));
  return (
    <section
      ref={frameRef}
      tabIndex={-1}
      aria-label={feature.title}
      aria-current={isActive || undefined}
      data-agent-pane={id}
      data-lead={(isLead && !isZoomed) || undefined}
      data-dragged={props.isDragged || undefined}
      data-drop-target={props.isDropTarget || undefined}
      onFocusCapture={activate}
      onPointerDownCapture={(event) => {
        keepMenuComposerOpen(event);
        parkPointer(event);
        activate();
        read();
      }}
      onMouseDownCapture={holdComposer}
      onPointerDown={onPointerDown}
      onKeyDownCapture={read}
      onWheel={(event) => {
        if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) read();
      }}
      onDoubleClick={(event) => {
        if (isTitleGesture(event.target)) actions.enlarge(id);
      }}
      style={frameStyle(rect, isLead && !isZoomed)}
      className={cn(
        "agent-pane group/card flex flex-col overflow-hidden rounded-[10px] border bg-card outline-none",
        isActive ? "unified-agent-active" : "border-border/70 hover:border-primary/35",
        props.isCovered && "invisible",
      )}
    >
      <PaneAttentionMark featureId={id} />
      {isLive ? (
        <PaneConversation
          activity={activity}
          feature={feature}
          project={project}
          isActive={isActive}
          isZoomed={isZoomed}
          isNew={props.isNew}
          canLead={canLead}
          actions={actions}
        />
      ) : (
        <PaneAtRest feature={feature} project={project} isInView={isInView} />
      )}
    </section>
  );
});

function isTitleGesture(target: EventTarget): boolean {
  return (
    target instanceof Element && target.closest(TITLE_LINE) !== null && !isInteractiveTarget(target)
  );
}

/**
 * A pane out of view, or under the enlarged one, does what a hidden conversation
 * does: it reads its agent now and then instead of drawing each word.
 */
function useShownActivity(isShown: boolean): WorkspaceActivity {
  const [activity] = useState(() => createWorkspaceActivity(isShown));
  useLayoutEffect(() => activity.set(isShown), [activity, isShown]);
  return activity;
}

function frameStyle({ left, top, width, height }: PaneRect, isLead: boolean): CSSProperties {
  if (isLead) {
    return {
      // It stays put while the strip scrolls under it, and nothing shows in its margin.
      position: "sticky",
      left: PANE_GAP,
      marginTop: PANE_GAP,
      outline: `${PANE_GAP}px solid var(--background)`,
      width,
      height,
    };
  }
  return { position: "absolute", left, top, width, height };
}

/**
 * A pane that changes place slides there. Only its position is animated, on the
 * compositor: animating its size would lay the conversation out on each frame.
 */
function useGlide(
  ref: RefObject<HTMLElement | null>,
  { left, top, width, height }: PaneRect,
  isZoomed: boolean,
): void {
  const previous = useRef({ left, top, width, height, isZoomed });
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { left, top, width, height, isZoomed };
    const deltaX = before.left - left;
    const deltaY = before.top - top;
    if (deltaX === 0 && deltaY === 0) return;
    // A resize moves the panes under the pointer, at once.
    const isResize = Math.abs(before.width - width) > 0.5 || Math.abs(before.height - height) > 0.5;
    if (isResize || isZoomed || before.isZoomed || animationsDisabled()) return;
    ref.current?.animate(
      [{ transform: `translate(${deltaX}px, ${deltaY}px)` }, { transform: "none" }],
      { duration: GLIDE_MS, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
    );
  }, [height, isZoomed, left, ref, top, width]);
}

/** Carries the state for the rim (`agents-view.css`) without re-rendering the pane. */
const PaneAttentionMark = memo(function PaneAttentionMark({
  featureId,
}: {
  featureId: number;
}): ReactElement {
  const { state } = useFeatureAttention(featureId);
  return <span hidden data-agent-pane-attention={state} />;
});

type PaneConversationProps = Pick<
  AgentPaneProps,
  "feature" | "project" | "isActive" | "isZoomed" | "isNew" | "actions"
> & { canLead: boolean; activity: WorkspaceActivity };

const PaneConversation = memo(function PaneConversation({
  activity,
  feature,
  project,
  isActive,
  isZoomed,
  isNew,
  canLead,
  actions,
}: PaneConversationProps): ReactElement {
  const title = useMemo(
    () => <AgentPaneTitle feature={feature} project={project} />,
    [feature, project],
  );
  const { id, is_pinned: isPinned } = feature;
  const paneActions = useMemo(
    () => (
      <AgentPaneActions
        featureId={id}
        isPinned={isPinned}
        isZoomed={isZoomed}
        canLead={canLead}
        actions={actions}
      />
    ),
    [actions, canLead, id, isPinned, isZoomed],
  );
  return (
    <WorkspaceActivityProvider value={activity}>
      <ResolvedModelProvider featureId={id} cwd={project.path}>
        <WebSocketSessionFeatureBlock
          sessionId={wsSessionIdFromFeature(id)}
          cwd={project.path}
          featureId={id}
          projectId={project.id}
          // Its tabs are not the conversation page's: a layout of its own, in memory.
          layoutFeatureId={-id}
          embedded
          hotkeysEnabled={isActive}
          requestedFocusTab={isNew ? "agent" : undefined}
          stripTitle={title}
          stripActions={paneActions}
        />
      </ResolvedModelProvider>
    </WorkspaceActivityProvider>
  );
});

/** Without its conversation: the title line only, at the height it has with it. */
function PaneAtRest({
  feature,
  project,
  isInView,
}: Pick<AgentPaneProps, "feature" | "project" | "isInView">): ReactElement {
  const { t } = useUiTranslation();
  // Nobody sees it out of view: it doesn't pulse there.
  const still = isInView ? undefined : "animate-none";
  return (
    <>
      <div data-pane-tab-strip className="flex shrink-0 items-center border-b border-border">
        <AgentPaneTitle feature={feature} project={project} atRest />
      </div>
      <div
        role="status"
        aria-label={t("agents.view.pane.loading", "Loading the conversation")}
        className="flex flex-1 flex-col justify-end gap-3 p-4"
      >
        <Skeleton className={cn("h-3 w-3/4", still)} />
        <Skeleton className={cn("h-3 w-1/2", still)} />
        <Skeleton className={cn("h-3 w-2/3", still)} />
      </div>
    </>
  );
}
