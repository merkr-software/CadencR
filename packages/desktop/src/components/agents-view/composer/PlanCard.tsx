import {
  memo,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type RefObject,
} from "react";
import { RssIcon, XIcon } from "lucide-react";
import type { Feature } from "@/api/generated";
import { ActivityTime } from "@/components/ActivityTime";
import { ProjectBadge } from "@/components/ProjectBadge";
import { AgentCardStatusGlyph } from "@/components/UnifiedAgentCardStatus";
import { useFeatureRowSummary } from "@/hooks/useFeatureRowSummary";
import { useInViewport } from "@/hooks/useInViewport";
import type { PaneRect } from "@/lib/agents-view/pane-geometry";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { AttentionState } from "@/lib/sidebar-attention";
import { cn } from "@/lib/utils";
import { useFeatureStatus } from "@/stores/session-status-selectors";

interface PlanCardProps extends PaneRect {
  feature: Feature;
  state: AttentionState;
  /** What brought it, said in full; null when nothing but the user did. */
  cameBy: string | null;
  scrollerRef: RefObject<HTMLElement | null>;
  isPointed: boolean;
  isDragged: boolean;
  isDropTarget: boolean;
  onRemove: (id: number) => void;
  onDragStart: (event: ReactPointerEvent<HTMLElement>, id: number) => void;
}

/** One agent at its place on the plan: what it is, and the last thing it said. */
export const PlanCard = memo(function PlanCard({
  id,
  left,
  top,
  width,
  height,
  feature,
  state,
  cameBy,
  scrollerRef,
  isPointed,
  isDragged,
  isDropTarget,
  onRemove,
  onDragStart,
}: PlanCardProps): ReactElement {
  const { t } = useUiTranslation();
  const { kind } = useFeatureStatus(id);
  const { setRef, inView } = useInViewport(scrollerRef, "200px");
  const summary = useFeatureRowSummary(id, state, inView);
  const removeLabel = t("agents.view.compose.takeOff", "Take “{{title}}” off the grid", {
    title: feature.title,
  });
  return (
    <article
      ref={setRef}
      aria-label={feature.title}
      data-plan-card={id}
      data-state={state}
      data-marked={isPointed || isDropTarget || undefined}
      onPointerDown={(event) => onDragStart(event, id)}
      style={{ left, top, width, height }}
      className={cn(
        "agents-plan-card group/plan absolute flex cursor-grab flex-col gap-1 overflow-hidden rounded-[10px] border border-border/70 bg-card px-2.5 py-2 select-none",
        isPointed && "bg-secondary",
        isDragged && "opacity-50",
      )}
    >
      <div className="flex h-5 shrink-0 items-center gap-1.5">
        <AgentCardStatusGlyph state={state} kind={kind} />
        <ProjectBadge projectId={feature.project_id} size="xs" />
        <ActivityTime
          iso={feature.last_activity_at}
          className="text-[11px] text-muted-foreground tabular-nums"
        />
        {cameBy !== null && (
          <span title={cameBy}>
            <RssIcon className="size-3 text-primary" aria-hidden />
          </span>
        )}
        <button
          type="button"
          aria-label={removeLabel}
          title={removeLabel}
          onClick={() => onRemove(id)}
          className="ml-auto flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 outline-none group-hover/plan:opacity-100 hover:bg-foreground/10 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <XIcon className="size-3.5" />
        </button>
      </div>
      <p className="line-clamp-3 shrink-0 text-[12.5px] leading-snug font-semibold text-foreground">
        {feature.title}
      </p>
      <p className="min-h-0 flex-1 overflow-hidden text-xs leading-normal text-muted-foreground">
        {summary?.preview}
      </p>
    </article>
  );
});
