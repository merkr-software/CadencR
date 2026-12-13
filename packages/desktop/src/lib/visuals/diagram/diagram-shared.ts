import type { Point } from "@dagrejs/dagre";

/** Small pieces the diagram's layout, routing and drawing share. */

export const SVG_NS = "http://www.w3.org/2000/svg";

/** An axis-aligned box by its top-left corner. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One decimal: enough for crisp SVG, short markup. */
export const round = (value: number) => Math.round(value * 10) / 10;

export const center = (box: Box): Point => ({
  x: box.x + box.width / 2,
  y: box.y + box.height / 2,
});
