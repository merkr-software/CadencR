import { useCallback, useMemo, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { gridTabAt, usePointerDrag, type DropTarget, type PointerDrag } from "../usePointerDrag";
import type { GridComposer } from "./useGridComposer";

/**
 * Drag an agent of the list, or of the plan: onto another one to take its place,
 * onto the plan to come last, onto a grid's tab to join it. From the plan back
 * onto the list, it leaves the grid.
 */
export function useComposerDrag(composer: GridComposer): PointerDrag {
  const isFromPlan = useRef(false);
  const { drag, ghostRef, startDrag } = usePointerDrag({
    targetAt: (id, x, y) => gridTabAt(x, y) ?? composerTargetAt(id, x, y, isFromPlan.current),
    onDrop: (id, target) => {
      if (target.kind === "agent") composer.dropOn(id, target.id);
      else if (target.kind === "grid") composer.sendTo(id, target.id);
      else if (target.kind === "list") composer.toggle(id);
      else composer.moveToEnd(id);
    },
  });
  const start = useCallback(
    (event: ReactPointerEvent<HTMLElement>, id: number): void => {
      isFromPlan.current = event.currentTarget.closest("[data-composer-plan]") !== null;
      startDrag(event, id);
    },
    [startDrag],
  );
  return useMemo(() => ({ drag, ghostRef, startDrag: start }), [drag, ghostRef, start]);
}

function composerTargetAt(
  id: number,
  x: number,
  y: number,
  isFromPlan: boolean,
): DropTarget | null {
  const under = document.elementFromPoint(x, y);
  const card = under?.closest<HTMLElement>("[data-plan-card]");
  if (card) {
    const overId = Number(card.dataset.planCard);
    return overId === id ? null : { kind: "agent", id: overId };
  }
  if (under?.closest("[data-composer-plan]")) return { kind: "end", id: 0 };
  return isFromPlan && under?.closest("[data-composer-list]") ? { kind: "list", id: 0 } : null;
}
