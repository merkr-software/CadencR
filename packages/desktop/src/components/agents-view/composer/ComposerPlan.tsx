import {
  memo,
  useMemo,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
} from "react";
import { PlusIcon } from "lucide-react";
import { useElementSize, type ElementSize } from "@/hooks/useElementSize";
import type { AgentFacts } from "@/lib/agents-view/agents-filter";
import {
  ACTIVE_GRID_ID,
  followOf,
  membershipOf,
  type AgentsGrid,
  type GridSeed,
} from "@/lib/agents-view/agents-grid";
import { computeStrip } from "@/lib/agents-view/pane-geometry";
import { computePlan, type PlanGeometry } from "@/lib/agents-view/plan-geometry";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import type { AgentsData } from "../useAgentsData";
import type { DropTarget } from "../usePointerDrag";
import { GridIdeas } from "./GridIdeas";
import { PlanCard } from "./PlanCard";
import type { GridComposer } from "./useGridComposer";

interface ComposerPlanProps {
  data: AgentsData;
  grid: AgentsGrid;
  size: ElementSize | null;
  columns: number;
  composer: GridComposer;
  /** The agent under the pointer in the list. */
  pointedId: number | null;
  draggedId: number | null;
  over: DropTarget | null;
  onAdd: () => void;
  /** Fill the grid with a proposed one. */
  onStart: (seed: GridSeed) => void;
  onDragStart: (event: ReactPointerEvent<HTMLElement>, id: number) => void;
}

/** The grid drawn small, at the places its conversations will have. */
export const ComposerPlan = memo(function ComposerPlan(props: ComposerPlanProps): ReactElement {
  const { data, grid, size, columns, composer, over } = props;
  const { t } = useUiTranslation();
  const areaRef = useRef<HTMLDivElement>(null);
  const area = useElementSize(areaRef);
  const plan = usePlan(grid, size, area, columns);
  const isEmpty = grid.screen.length === 0;
  const isUntouched = isEmpty && grid.follows.length === 0 && grid.id !== ACTIVE_GRID_ID;
  return (
    <div
      ref={areaRef}
      data-composer-plan
      className={cn(
        "agents-plan relative min-h-0 flex-1 overflow-auto",
        over?.kind === "end" && "shadow-[inset_0_0_0_2px_var(--primary)]",
      )}
    >
      {isUntouched && <GridIdeas data={data} onPick={props.onStart} />}
      {isEmpty && !isUntouched && (
        <p className="px-4 py-6 text-sm text-muted-foreground">
          {t("agents.view.compose.nobodyYet", "Nobody for now. The next ones will show here.")}
        </p>
      )}
      {plan && (
        <div className="relative h-full" style={{ width: plan.width }}>
          <PlanScreen plan={plan} />
          {plan.cards.map((card) => {
            const feature = data.features.get(card.id);
            const agent = data.agents.get(card.id);
            if (!feature || !agent) return null;
            return (
              <PlanCard
                key={card.id}
                {...card}
                feature={feature}
                state={agent.state}
                cameBy={cameByOf(grid, agent, t)}
                scrollerRef={areaRef}
                isPointed={props.pointedId === card.id}
                isDragged={props.draggedId === card.id}
                isDropTarget={over?.kind === "agent" && over.id === card.id}
                onRemove={composer.toggle}
                onDragStart={props.onDragStart}
              />
            );
          })}
          <NextPlace plan={plan} onAdd={props.onAdd} />
        </div>
      )}
    </div>
  );
});

/** What brought it, when nobody picked it; null otherwise. */
function cameByOf(grid: AgentsGrid, agent: AgentFacts, t: UiTranslator): string | null {
  if (membershipOf(grid, agent.id) !== "followed") return null;
  const group = followOf(grid, agent);
  return group
    ? t("agents.view.compose.cameBy", "Came by itself: the grid follows “{{name}}”", {
        name: group.name,
      })
    : t("agents.view.compose.isFollowed", "In the grid: a followed group brought it");
}

function usePlan(
  { screen: ids, layout, leadId, widths, splits }: AgentsGrid,
  size: ElementSize | null,
  area: ElementSize | null,
  columns: number,
): PlanGeometry | null {
  return useMemo(() => {
    if (!size || !area || ids.length === 0) return null;
    const strip = computeStrip({ ids, ...size, layout, columns, leadId, widths, splits });
    return computePlan(strip, area);
  }, [area, columns, ids, layout, leadId, size, splits, widths]);
}

/** What the page shows before any scroll, and how many are beyond it. */
function PlanScreen({ plan }: { plan: PlanGeometry }): ReactElement {
  const { t } = useUiTranslation();
  const { screen, onScreen, beyond } = plan;
  return (
    <>
      <p
        style={{ left: screen.left + 2 }}
        className="absolute top-2 text-xs whitespace-nowrap text-muted-foreground"
      >
        {t("agents.view.compose.onScreen", "On screen: {{count}}", { count: onScreen })}
      </p>
      {beyond > 0 && (
        <p
          style={{ left: screen.left + screen.width + 4 }}
          className="absolute top-2 text-xs whitespace-nowrap text-muted-foreground"
        >
          {t("agents.view.compose.beyond", "By scrolling: {{count}}", { count: beyond })}
        </p>
      )}
      <div
        aria-hidden="true"
        style={screen}
        className="pointer-events-none absolute rounded-xl border border-border bg-foreground/3"
      />
    </>
  );
}

/** After the last one: where the next goes. */
function NextPlace({ plan, onAdd }: { plan: PlanGeometry; onAdd: () => void }): ReactElement {
  const { t } = useUiTranslation();
  const label = t("agents.view.add.label", "Add an agent");
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onAdd}
      style={plan.next}
      className="absolute flex items-center justify-center rounded-lg border border-dashed border-border text-muted-foreground outline-none hover:border-primary/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      <PlusIcon className="size-4" />
    </button>
  );
}
