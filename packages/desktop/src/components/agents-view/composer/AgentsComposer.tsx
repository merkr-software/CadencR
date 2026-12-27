import {
  useCallback,
  useImperativeHandle,
  useRef,
  useState,
  type ReactElement,
  type Ref,
} from "react";
import type { UnifiedAgentsPerRowSetting } from "@/components/UnifiedAgentsPerRowSetting";
import type { ElementSize } from "@/hooks/useElementSize";
import type { AgentsGrid, GridSeed } from "@/lib/agents-view/agents-grid";
import type { AgentsFinderHandle } from "../AgentsFinder";
import { DragGhost } from "../DragGhost";
import type { AgentsData } from "../useAgentsData";
import { ComposerHeader } from "./ComposerHeader";
import { ComposerList } from "./ComposerList";
import { ComposerPlan } from "./ComposerPlan";
import { useComposerDrag } from "./useComposerDrag";
import { useGridComposer } from "./useGridComposer";

interface AgentsComposerProps {
  ref: Ref<AgentsFinderHandle>;
  data: AgentsData;
  grid: AgentsGrid;
  /** The room the conversations have: the plan shows what they would get. */
  size: ElementSize | null;
  columns: UnifiedAgentsPerRowSetting;
  onDone: () => void;
  onDelete: () => void;
}

/**
 * Choose who is in the grid: every agent in a list on the left, the grid drawn
 * small on the right. Its conversations are not loaded meanwhile.
 */
export function AgentsComposer({
  ref,
  data,
  grid,
  size,
  columns,
  onDone,
  onDelete,
}: AgentsComposerProps): ReactElement {
  const searchRef = useRef<HTMLInputElement>(null);
  const [pointedId, setPointedId] = useState<number | null>(null);
  const composer = useGridComposer(data);
  const { drag, ghostRef, startDrag } = useComposerDrag(composer);
  const focusSearch = useCallback(() => searchRef.current?.focus(), []);
  // The proposed grids go away with the button just clicked: the focus goes to the search.
  const start = useCallback(
    (seed: GridSeed): void => {
      composer.start(seed);
      focusSearch();
    },
    [composer, focusSearch],
  );
  useImperativeHandle(ref, () => ({ focus: focusSearch }), [focusSearch]);
  const dragged = drag && data.features.get(drag.id);
  const over = drag?.over ?? null;
  return (
    <div data-agents-composer className="flex min-h-0 flex-1">
      <ComposerList
        // Another grid is chosen from the start of the list.
        key={grid.id}
        {...{ searchRef, data, grid, composer, onDone }}
        isDropTarget={over?.kind === "list"}
        onPoint={setPointedId}
        onDragStart={startDrag}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <ComposerHeader {...{ grid, columns, composer, onDelete }} />
        <ComposerPlan
          {...{ data, grid, size, composer, pointedId, over }}
          columns={columns.value}
          draggedId={drag?.id ?? null}
          onAdd={focusSearch}
          onStart={start}
          onDragStart={startDrag}
        />
      </div>
      {dragged && <DragGhost ref={ghostRef} feature={dragged} />}
    </div>
  );
}
