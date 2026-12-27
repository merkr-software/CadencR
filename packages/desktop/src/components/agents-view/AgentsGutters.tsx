import {
  memo,
  useCallback,
  useEffect,
  useRef,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
} from "react";
import {
  dragColumnGutter,
  dragRowGutter,
  PANE_GAP,
  type StripGeometry,
} from "@/lib/agents-view/pane-geometry";
import { useUiTranslation } from "@/lib/i18n/ui";
import { popResize, pushResize } from "@/lib/resize-coordinator";
import { cn } from "@/lib/utils";
import { useAgentsViewStore } from "@/stores/agents-view-store";

const KEYBOARD_STEP = 24;

interface GutterProps {
  geometry: StripGeometry;
  index: number;
}

/** The gaps of the strip, draggable: between columns, and inside a two-row column. */
export const AgentsGutters = memo(function AgentsGutters({
  geometry,
}: {
  geometry: StripGeometry;
}): ReactElement {
  const { columns, lead } = geometry;
  return (
    <>
      {columns.map((column, index) => (
        // A column keeps its gutter as long as the agent at its top does.
        <GutterPair
          key={column.ids[0]}
          geometry={geometry}
          index={index}
          // Beside a lead pane every column has the same width.
          hasColumnGutter={lead === null && index < columns.length - 1}
          hasRowGutter={column.ids.length === 2}
        />
      ))}
    </>
  );
});

function GutterPair({
  geometry,
  index,
  hasColumnGutter,
  hasRowGutter,
}: GutterProps & { hasColumnGutter: boolean; hasRowGutter: boolean }): ReactElement {
  return (
    <>
      {hasColumnGutter && <Gutter axis="x" geometry={geometry} index={index} />}
      {hasRowGutter && <Gutter axis="y" geometry={geometry} index={index} />}
    </>
  );
}

function resize(axis: "x" | "y", geometry: StripGeometry, index: number, delta: number): void {
  useAgentsViewStore
    .getState()
    .setSizes(
      axis === "x"
        ? { widths: dragColumnGutter(geometry, index, delta) }
        : { splits: dragRowGutter(geometry, index, delta) },
    );
}

function Gutter({ axis, geometry, index }: GutterProps & { axis: "x" | "y" }): ReactElement {
  const { t } = useUiTranslation();
  const onPointerDown = useGutterDrag(axis, geometry, index);
  const isColumn = axis === "x";
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>): void => {
      const [less, more] = isColumn ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
      const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
      if (!plain || (event.key !== less && event.key !== more)) return;
      event.preventDefault();
      resize(axis, geometry, index, event.key === more ? KEYBOARD_STEP : -KEYBOARD_STEP);
      useAgentsViewStore.getState().keepSizes();
    },
    [axis, geometry, index, isColumn],
  );
  const column = geometry.columns[index];
  const top = geometry.panes.find((pane) => pane.id === column.ids[0]);
  const share = isColumn
    ? column.width / (column.width + (geometry.columns[index + 1]?.width ?? 0))
    : (top?.height ?? 0) / (geometry.height - 3 * PANE_GAP);
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={isColumn ? "vertical" : "horizontal"}
      // The first one's share of the two.
      aria-valuenow={Math.round(share * 100)}
      aria-label={
        isColumn
          ? t("agents.view.gutter.columns", "Resize these two columns")
          : t("agents.view.gutter.rows", "Resize these two agents")
      }
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => useAgentsViewStore.getState().resetSizes(isColumn ? "widths" : "splits")}
      style={
        isColumn
          ? { left: column.left + column.width, width: PANE_GAP }
          : {
              left: column.left,
              width: column.width,
              top: (top?.top ?? 0) + (top?.height ?? 0),
              height: PANE_GAP,
            }
      }
      className={cn(
        "agents-gutter absolute z-[2] outline-none",
        isColumn ? "inset-y-2 cursor-col-resize" : "cursor-row-resize",
      )}
      data-axis={axis}
    />
  );
}

/** Follows the pointer from the layout the drag started on, one update a frame. */
function useGutterDrag(
  axis: "x" | "y",
  geometry: StripGeometry,
  index: number,
): (event: ReactPointerEvent<HTMLDivElement>) => void {
  const cleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanupRef.current?.(), []);
  return useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      if (event.button !== 0) return;
      event.preventDefault();
      const handle = event.currentTarget;
      handle.setPointerCapture(event.pointerId);
      const origin = axis === "x" ? event.clientX : event.clientY;
      let delta = 0;
      let frame = 0;
      const apply = (): void => {
        frame = 0;
        resize(axis, geometry, index, delta);
      };
      const onMove = (move: PointerEvent): void => {
        delta = (axis === "x" ? move.clientX : move.clientY) - origin;
        if (frame === 0) frame = requestAnimationFrame(apply);
      };
      const onEnd = (): void => {
        if (frame !== 0) apply();
        cleanupRef.current?.();
        useAgentsViewStore.getState().keepSizes();
      };
      // Terminals, editors and transcripts hold their reflow until the drag ends.
      pushResize();
      handle.dataset.dragging = "true";
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onEnd);
      handle.addEventListener("pointercancel", onEnd);
      cleanupRef.current = () => {
        cancelAnimationFrame(frame);
        delete handle.dataset.dragging;
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onEnd);
        handle.removeEventListener("pointercancel", onEnd);
        popResize();
        cleanupRef.current = null;
      };
    },
    [axis, geometry, index],
  );
}
