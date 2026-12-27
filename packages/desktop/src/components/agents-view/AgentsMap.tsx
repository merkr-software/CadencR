import { memo, type ReactElement, type Ref } from "react";
import type { Feature } from "@/api/generated";
import { attentionLabel } from "@/components/UnifiedAgentCardStatus";
import { useFeatureAttention } from "@/hooks/useFeatureAttention";
import {
  mapFrame,
  type PaneRect,
  type StripGeometry,
  type StripMap,
} from "@/lib/agents-view/pane-geometry";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { AttentionState } from "@/lib/sidebar-attention";
import { cn } from "@/lib/utils";
import { useFeatureStatus } from "@/stores/session-status-selectors";

export const MAP_HEIGHT = 26;
export const MAP_MAX_WIDTH = 250;

interface AgentsMapProps {
  geometry: StripGeometry;
  map: StripMap;
  /** Moved by the strip's scroll, without a render (`useStripScroll`). */
  frameRef: Ref<HTMLElement>;
  features: ReadonlyMap<number, Feature>;
  activeId: number | null;
  isZoomed: boolean;
  goTo: (id: number) => void;
}

/** The strip in miniature: one cell per pane, colored by its state; a click goes there. */
export const AgentsMap = memo(function AgentsMap({
  geometry,
  map,
  frameRef,
  features,
  activeId,
  isZoomed,
  goTo,
}: AgentsMapProps): ReactElement {
  const { t } = useUiTranslation();
  const frame = isZoomed ? null : mapFrame(geometry, map, 0);
  return (
    <div
      role="group"
      data-agents-map
      aria-label={t("agents.view.map.label", "Map of the agents on screen")}
      style={{ width: map.width, height: MAP_HEIGHT }}
      className="titlebar-no-drag relative shrink-0"
    >
      {map.cells.map((cell) => (
        <Cell
          key={cell.id}
          cell={cell}
          title={features.get(cell.id)?.title ?? ""}
          isActive={cell.id === activeId}
          goTo={goTo}
        />
      ))}
      {frame && (
        <span
          ref={frameRef}
          aria-hidden="true"
          style={{ width: frame.width }}
          className="pointer-events-none absolute inset-y-[-3px] left-0 rounded-[5px] border border-foreground/45"
        />
      )}
    </div>
  );
});

export const CELL_COLOR: Record<AttentionState, string> = {
  waiting: "bg-(--acc-yellow)",
  failed: "bg-(--acc-red)",
  working: "bg-(--color-blue-500)/70",
  unread: "bg-(--acc-green)",
  idle: "bg-muted-foreground/30",
};

function Cell({
  cell: { id, left, top, width, height },
  title,
  isActive,
  goTo,
}: {
  cell: PaneRect;
  title: string;
  isActive: boolean;
  goTo: (id: number) => void;
}): ReactElement {
  const { state } = useFeatureAttention(id);
  const { kind } = useFeatureStatus(id);
  const label = `${title} · ${attentionLabel(state, kind)}`;
  return (
    <button
      type="button"
      // The keyboard moves between the panes themselves.
      tabIndex={-1}
      title={label}
      aria-label={label}
      onClick={() => goTo(id)}
      style={{ left, top, width, height }}
      className="group/cell absolute p-px outline-none"
    >
      <span
        className={cn(
          "block size-full rounded-[3px] opacity-80 group-hover/cell:opacity-100",
          CELL_COLOR[state],
          isActive && "opacity-100 outline-2 -outline-offset-1 outline-foreground",
        )}
      />
    </button>
  );
}
