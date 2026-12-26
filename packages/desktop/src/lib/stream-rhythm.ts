/**
 * The agent stream's vertical rhythm (DESIGN.md, "Vertical rhythm"): every two
 * neighbouring rows sit the same visible distance apart, whatever they are, so
 * each row has as much room above as below. Only consecutive work steps stack
 * closer, as one group.
 *
 * The gap between two rows is set once, as padding under the upper one, from
 * both rows' kinds. Hanging it below rather than above keeps rows that are
 * already on screen still when an older history page loads above them: that
 * page arrives with its own spacing complete, and only the live tail row
 * changes when a new row joins it. Gaps are measured between visible pixels:
 * each row's box overhangs its ink by its line height's leading, and
 * `INK_INSET_PX` takes that off.
 */
import type { AgentBlockData } from "@/types/agent-block";
import type { DisplayItem } from "@/types/agent-stream";
import { rendersResultAsProse } from "@/lib/agent-block-content";
import {
  drawsVisualInFull,
  EMPTY_VISUAL_CARRIER_INDEX,
  type VisualCarrierIndex,
} from "@/lib/visual-artifact";

/** What a row is, as far as spacing goes. */
type RowFamily = "prompt" | "prose" | "step" | "visual" | "closing";

/** The running turn's "Working" cursor, which stands where the closing line will. */
type RhythmRow = RowFamily | "cursor";

/** Visible gap between two rows. Hover actions float in it, so it fits their 20px line. */
const ROW_GAP_PX = 24;
/** Visible gap between two consecutive work steps. */
const STEP_GAP_PX = 12;

/**
 * A visual's own room: `VISUAL_BLOCK_MARGIN` (18px) and its frame's 2px kit
 * padding, which keep it ~24px from the prose around it inside a reply. A
 * visual drawn as its own row keeps that same distance from its neighbours.
 */
const VISUAL_INK_INSET_PX = 20;

/** Room above the transcript's first row, constant so a history load moves nothing. */
export const STREAM_TOP_GAP_PX = ROW_GAP_PX;

/** Space between each row's box and its first (top) and last (bottom) visible pixel. */
const INK_INSET_PX: Record<RhythmRow, { top: number; bottom: number }> = {
  prompt: { top: 0, bottom: 0 },
  prose: { top: 2, bottom: 3 },
  step: { top: 4, bottom: 4 },
  visual: { top: VISUAL_INK_INSET_PX, bottom: VISUAL_INK_INSET_PX },
  closing: { top: 0, bottom: 2 },
  cursor: { top: 0, bottom: 0 },
};

function blockFamily(block: AgentBlockData, visuals: VisualCarrierIndex): RowFamily {
  if (block.type === "user_message") return "prompt";
  if (block.type === "turn_summary") return "closing";
  if (block.type === "text" || rendersResultAsProse(block)) return "prose";
  // A superseded or failed visual call is one line, spaced like any step.
  return drawsVisualInFull(block, visuals) ? "visual" : "step";
}

function rowFamily(item: DisplayItem, visuals: VisualCarrierIndex): RowFamily {
  if (item.kind === "flow" || item.kind === "launch") return "step";
  // A gap row is one line of type with no leading to take off, like a prompt's box.
  return item.kind === "gap" ? "prompt" : blockFamily(item.block, visuals);
}

/** Padding between `upper` and `lower` that leaves one visible gap between them. */
function spaceBetween(upper: RhythmRow, lower: RhythmRow): number {
  const gap = upper === "step" && lower === "step" ? STEP_GAP_PX : ROW_GAP_PX;
  return Math.max(0, gap - INK_INSET_PX[upper].bottom - INK_INSET_PX[lower].top);
}

/**
 * Set each row's `spaceBelow` from the row after it; the last row has none
 * yet. `visuals` says which visual calls draw their visual in full.
 */
export function spaceRows(
  items: DisplayItem[],
  visuals: VisualCarrierIndex = EMPTY_VISUAL_CARRIER_INDEX,
): DisplayItem[] {
  let below: RowFamily | null = null;
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    const family = rowFamily(item, visuals);
    item.spaceBelow = below === null ? 0 : spaceBetween(family, below);
    // A settled launch may show nothing: the row above is spaced from the one
    // after it, and the launch pads itself when it does show.
    if (item.kind !== "launch" || below === null) below = family;
  }
  return items;
}

/** Padding above the "Working" cursor, under the transcript's last row. */
export function cursorSpaceAbove(
  lastRow: DisplayItem | undefined,
  visuals: VisualCarrierIndex = EMPTY_VISUAL_CARRIER_INDEX,
): number {
  return lastRow ? spaceBetween(rowFamily(lastRow, visuals), "cursor") : 0;
}
