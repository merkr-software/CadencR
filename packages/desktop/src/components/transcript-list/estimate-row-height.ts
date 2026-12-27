import { foldsAsReply } from "@/lib/agent-message-origin";
import { isVisualArtifactCarrier } from "@/lib/visual-artifact";
import type { DisplayItem } from "@/types/agent-stream";

/** A visual or an image drawn in a reply, before it was ever measured. */
const VISUAL_ESTIMATE_PX = 400;
/** A long reply relayed from another conversation, folded (`SessionReplyBody`). */
const FOLDED_REPLY_ESTIMATE_PX = 260;
/** A worktree launch with a few setup commands. */
const LIVE_LAUNCH_ESTIMATE_PX = 180;
const LINE_PX = 22;
const CHARS_PER_LINE = 90;
/** Prose past this is counted no further: the estimate only has to be in the right order. */
const TALLEST_PROSE_PX = 900;
/** An image, or a fence drawn as something else than its code (`RENDERED_FENCES`). */
const EMBED_PATTERN = /!\[|```(?:mermaid|vega-lite|cadencr-html|cadencr-ui)/g;

/**
 * A rough height for a row never mounted yet. It only sizes the scrollbar and
 * how many rows an opening conversation mounts first: the view hangs from the
 * transcript's end, so a wrong one moves nothing on screen.
 */
export function estimateRowHeight(item: DisplayItem): number {
  const space = item.spaceBelow ?? 0;
  if (item.kind === "gap") return 24 + space;
  if (item.kind === "flow") return 32 + space;
  if (item.kind === "launch") return item.live ? LIVE_LAUNCH_ESTIMATE_PX : 24 + space;
  const { type, content } = item.block;
  if (type !== "text" && type !== "user_message" && type !== "tool_result") {
    return (isVisualArtifactCarrier(item.block) ? VISUAL_ESTIMATE_PX : 36) + space;
  }
  const prose = 24 + Math.ceil(content.length / CHARS_PER_LINE) * LINE_PX;
  if (foldsAsReply(item.block)) return Math.min(FOLDED_REPLY_ESTIMATE_PX, prose) + space;
  const embeds = type === "text" ? (content.match(EMBED_PATTERN)?.length ?? 0) : 0;
  return Math.min(TALLEST_PROSE_PX, prose) + embeds * VISUAL_ESTIMATE_PX + space;
}
