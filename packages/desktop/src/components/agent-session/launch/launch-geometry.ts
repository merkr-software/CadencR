/**
 * The launch graph's geometry: lanes side by side, one fixed-height row per
 * step. Every line is drawn inside its own row and stops short of the nodes,
 * so nothing has to be masked behind them on a glass or textured theme.
 */

/** Row heights, in px. A row keeps its own whatever it says. */
export const ROW_PX = 28;
export const COMMAND_ROW_PX = 22;

const FIRST_LANE_PX = 9;
const LANE_GAP_PX = 16;
/** From a node's centre to its text. */
const TEXT_GAP_PX = 18;
/** Blank kept between a line's end and the node it leads to. */
const NODE_CLEARANCE_PX = 2;

export type NodeSize = "agent" | "step" | "dot" | "command";

export const NODE_PX: Record<NodeSize, number> = { agent: 16, step: 12, dot: 8, command: 8 };

export const laneX = (lane: number): number => FIRST_LANE_PX + lane * LANE_GAP_PX;
export const textX = (lane: number): number => laneX(lane) + TEXT_GAP_PX;

/** Width of the box a row's lines are drawn in. */
export const railPx = (lane: number): number => laneX(lane) + NODE_PX.step / 2;

/** Height of the one-line record the graph folds into. */
export const RECORD_PX = 24;

/** From the record's own node to where the graph drew the same step. */
export function recordOrigin(forked: boolean): { x: number; y: number } {
  return {
    x: laneX(forked ? 1 : 0) - NODE_PX.step / 2,
    y: (forked ? ROW_PX : 0) + (ROW_PX - RECORD_PX) / 2,
  };
}

/** From a node's centre to where its lines stop. */
export const nodeGap = (size: NodeSize): number => NODE_PX[size] / 2 + NODE_CLEARANCE_PX;

/** A lane running from the top of a row to its bottom, past its node. */
export const throughPath = (lane: number, height: number): string => `M${laneX(lane)} 0V${height}`;

/** From the row above down to the row's node. */
export const inPath = (lane: number, height: number, size: NodeSize): string =>
  `M${laneX(lane)} 0V${height / 2 - nodeGap(size)}`;

/** From the row's node down to the row below. */
export const outPath = (lane: number, height: number, size: NodeSize): string =>
  `M${laneX(lane)} ${height / 2 + nodeGap(size)}V${height}`;

/** From the lane on the left, round a corner into the row's node. */
export function forkPath(lane: number, height: number, size: NodeSize): string {
  const from = laneX(lane - 1);
  const to = laneX(lane) - nodeGap(size);
  const middle = height / 2;
  const radius = to - from;
  return `M${from} 0V${middle - radius}Q${from} ${middle} ${to} ${middle}`;
}
