import type { WebContents } from "electron";

import {
  formatSourceLocation,
  primarySource,
  sourceFileName,
  type BrowserElementSource,
} from "../../../src/shared/browser-source";
import { executeBrowserScript } from "../browser-document-security";
import { isHoverCurrentScript, nextHoverScript } from "../browser-element-context-script";
import {
  armHoverLabelScript,
  hoverMovesScript,
  removeHoverLabelScript,
  showHoverLabelScript,
} from "./hover-label-script";
import { SOURCE_WORLD_ID } from "./loaded-scripts";
import { parseSourceHover } from "./probe-schema";
import type { SourceSession } from "./source-session";

function hoverLabel(source: BrowserElementSource): string | null {
  const place = primarySource(source);
  return place ? formatSourceLocation({ ...place, path: sourceFileName(place) }) : null;
}

/**
 * Names the file of the element under the pointer until the picker is gone. One
 * lookup at a time, asked for only once the pointer rests: moving the mouse
 * costs the page nothing.
 */
export async function followHoveredSource(
  contents: WebContents,
  pickerId: string,
  session: SourceSession,
  signal: AbortSignal,
): Promise<void> {
  const inLabelWorld = (code: string): Promise<unknown> =>
    contents.executeJavaScriptInIsolatedWorld(SOURCE_WORLD_ID, [{ code }]);
  try {
    await inLabelWorld(armHoverLabelScript());
    while (!signal.aborted) {
      const hover = parseSourceHover(
        await executeBrowserScript(contents, nextHoverScript(pickerId)),
      );
      if (!hover || signal.aborted) break;
      const source = await session.resolve(hover.probe);
      const label = source && hoverLabel(source);
      if (!label || signal.aborted) continue;
      // The lookup took time: the pointer may be on another element by now.
      const moves = await inLabelWorld(hoverMovesScript());
      const current: unknown = await executeBrowserScript(contents, isHoverCurrentScript(pickerId));
      if (current === true) await inLabelWorld(showHoverLabelScript(label, hover.rect, moves));
    }
    await inLabelWorld(removeHoverLabelScript());
  } catch (error) {
    // Only a visual cue: the selection goes on without it.
    if (!signal.aborted) console.warn("[browser] hovered source is not shown:", error);
  }
}
