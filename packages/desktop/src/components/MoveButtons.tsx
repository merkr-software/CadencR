import type { ReactElement } from "react";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useArrowMoves } from "@/hooks/useArrowMoves";
import { useUiTranslation } from "@/lib/i18n/ui";

/** The way to reorder a list of sections without dragging. */
export function MoveButtons({
  label,
  order,
  first,
  last,
  onMove,
}: {
  /** What moves, in the buttons' names. */
  label: string;
  order: readonly string[];
  first: boolean;
  last: boolean;
  onMove: (direction: "up" | "down") => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const { upRef, downRef, move } = useArrowMoves(order, first, last, onMove);
  return (
    <>
      <Button
        ref={upRef}
        type="button"
        variant="ghost"
        size="icon-xs"
        disabled={first}
        aria-label={t("sidebar.sectionOrder.moveBlockUp", "Move {{label}} up", { label })}
        title={t("sidebar.sectionOrder.moveUp", "Move up")}
        onClick={() => move("up")}
      >
        <ArrowUpIcon />
      </Button>
      <Button
        ref={downRef}
        type="button"
        variant="ghost"
        size="icon-xs"
        disabled={last}
        aria-label={t("sidebar.sectionOrder.moveBlockDown", "Move {{label}} down", { label })}
        title={t("sidebar.sectionOrder.moveDown", "Move down")}
        onClick={() => move("down")}
      >
        <ArrowDownIcon />
      </Button>
    </>
  );
}
