import { ROW_KEY_ATTRIBUTE } from "./view-anchor";
import type { TranscriptDom } from "./view-hold";

/** A row to bring into view, and where. */
export interface RowTarget {
  key: string;
  /** Where the row's top goes, in px under the view's top; `center` centers it. */
  at: number | "center";
  /** Glides there when the row is mounted and near. */
  smooth?: boolean;
  /** Its row is in place. Not called when the reader takes over first. */
  onArrive?: (row: Element) => void;
}

/** The mounted row of that key, if it is. */
export function rowElement({ list }: TranscriptDom, key: string): Element | null {
  return list.querySelector(`[${ROW_KEY_ATTRIBUTE}="${CSS.escape(key)}"]`);
}

/** How far the view is from having the target in place; null while its row is not mounted. */
export function missBy(dom: TranscriptDom, { key, at }: RowTarget): number | null {
  const row = rowElement(dom, key)?.getBoundingClientRect();
  if (!row) return null;
  const scroller = dom.scroller.getBoundingClientRect();
  const wanted = at === "center" ? (scroller.height - row.height) / 2 : at;
  return row.top - scroller.top - wanted;
}
