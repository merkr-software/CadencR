import { useCallback, useState } from "react";
import { watchSize } from "@/hooks/useContentOverflow";

/** The least a column needs: two show from twice that. */
const COLUMN_PX = 420;
const MAX_COLUMNS = 3;

export interface BoardSize {
  /**
   * Whether it is on screen. Measured, not read from the layout: a phone and
   * full screen show one tab, whatever panes the stored layout has.
   */
  visible: boolean;
  /** How many columns it has room for; the last answer while it is hidden. */
  columns: number;
}

/** The size of the Home board, and the ref of the element it is measured on. */
export function useBoardSize(): [
  BoardSize,
  (element: HTMLElement | null) => (() => void) | undefined,
] {
  const [size, setSize] = useState<BoardSize>({ visible: false, columns: 1 });
  const measure = useCallback((element: HTMLElement | null) => {
    if (!element) return undefined;
    return watchSize(element, ({ clientWidth }) =>
      setSize((previous) => {
        const visible = clientWidth > 0;
        const columns = visible
          ? Math.min(MAX_COLUMNS, Math.max(1, Math.floor(clientWidth / COLUMN_PX)))
          : previous.columns;
        return visible === previous.visible && columns === previous.columns
          ? previous
          : { visible, columns };
      }),
    );
  }, []);
  return [size, measure];
}
