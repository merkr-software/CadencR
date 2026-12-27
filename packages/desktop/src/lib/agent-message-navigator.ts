import type { SessionPrompt } from "@/api/generated";
import { withoutCutReference } from "@/components/prompt-editor/prompt-syntax";
import type { AgentBlockData } from "@/types/agent-block";
import type { DisplayItem, HistoryGap } from "@/types/agent-stream";
import { parseUserMessageContent } from "@/types/agent-types";

/**
 * Workspace setting key for the agent-tab message navigator (the rail of
 * user-message ticks along the stream's right edge). Stored as "true" /
 * "false"; unset (null) resolves to enabled.
 */
export const AGENT_MESSAGE_NAVIGATOR_SETTING_KEY = "agent_message_navigator_enabled";

/**
 * Workspace setting key for the navigator's visible range: a band behind the
 * ticks of the prompts whose turns are on screen. Same storage as above.
 */
export const AGENT_MESSAGE_NAVIGATOR_RANGE_SETTING_KEY = "agent_message_navigator_range_enabled";

/**
 * Workspace setting key for the sticky prompt: a one-line reminder at the top
 * of the transcript of the prompt the reply being read answers. Same storage.
 */
export const AGENT_STICKY_PROMPT_SETTING_KEY = "agent_sticky_prompt_enabled";

/**
 * Parse a persisted navigator setting (the rail, its visible range, the
 * sticky prompt). Each defaults to on.
 */
export function parseAgentMessageNavigator(value: string | null | undefined): boolean {
  return value !== "false";
}

/** Which of the navigator's reading aids are shown. */
export interface MessageNavigatorDisplay {
  /** The rail of ticks, and its ⌥↑ / ⌥↓ shortcuts. */
  rail: boolean;
  /** The band marking, on the rail, the prompts whose turns are on screen. */
  visibleRange: boolean;
  /** The reminder of the prompt being answered, at the transcript's top. */
  stickyPrompt: boolean;
}

/** One user prompt the navigator can jump to. */
export interface UserMessageMark {
  /** Stable React key: the DB id once persisted, else the live block id. */
  key: string;
  messageDbId?: number;
  /** Its transcript row (key, and index in the display items), or null while it isn't loaded. */
  rowKey: string | null;
  rowIndex: number | null;
  /** Prompt text, whitespace-collapsed for the preview. */
  text: string;
  createdAt?: string;
  imageCount: number;
  attachmentCount: number;
}

/** Only what the user typed: messages other sessions or the system wrote are left out. */
function isOwnPrompt(block: AgentBlockData): boolean {
  if (block.type !== "user_message" || block.parentToolUseId) return false;
  const kind = block.origin?.originKind;
  return kind !== "session_generated" && kind !== "system_generated";
}

interface PromptSummary {
  text: string;
  imageCount: number;
  attachmentCount: number;
}

/**
 * Parsed prompt per block object. Blocks are immutable, so a streaming chunk
 * (which rebuilds the item list) re-uses every prompt's parse instead of
 * re-running `JSON.parse` over structured prompts on each chunk.
 */
const summaryCache = new WeakMap<AgentBlockData, PromptSummary>();

function summarize(block: AgentBlockData): PromptSummary {
  const cached = summaryCache.get(block);
  if (cached) return cached;
  const parsed = parseUserMessageContent(block.content);
  const summary = {
    text: parsed.text.replace(/\s+/g, " ").trim(),
    imageCount: parsed.images.length,
    attachmentCount: parsed.attachments.length,
  };
  summaryCache.set(block, summary);
  return summary;
}

function loadedMark(block: AgentBlockData, rowKey: string, rowIndex: number): UserMessageMark {
  const summary = summarize(block);
  return {
    key: block.messageDbId === undefined ? block.id : `db:${block.messageDbId}`,
    messageDbId: block.messageDbId,
    rowKey,
    rowIndex,
    createdAt: block.createdAt,
    ...summary,
  };
}

/** The user's prompts among the rows currently paged in, in stream order. */
export function collectLoadedMarks(items: readonly DisplayItem[]): UserMessageMark[] {
  const marks: UserMessageMark[] = [];
  for (let rowIndex = 0; rowIndex < items.length; rowIndex += 1) {
    const item = items[rowIndex];
    if (item.kind === "block" && isOwnPrompt(item.block)) {
      marks.push(loadedMark(item.block, item.key, rowIndex));
    }
  }
  return marks;
}

/**
 * The full prompt list: every prompt the server knows about (so the rail
 * doesn't grow as history pages in), placed on its row when loaded, followed
 * by loaded prompts the server list doesn't have yet — a prompt still in
 * flight, or one sent after the list was fetched. Without a server list the
 * loaded prompts are all we can show.
 */
export function mergeMarks(
  prompts: readonly SessionPrompt[] | undefined,
  loaded: readonly UserMessageMark[],
): UserMessageMark[] {
  if (!prompts) return [...loaded];
  const loadedById = new Map<number, UserMessageMark>();
  for (const mark of loaded) {
    if (mark.messageDbId !== undefined) loadedById.set(mark.messageDbId, mark);
  }
  const marks: UserMessageMark[] = prompts.map((prompt) => {
    const loadedPrompt = loadedById.get(prompt.id);
    return {
      key: `db:${prompt.id}`,
      messageDbId: prompt.id,
      rowKey: loadedPrompt?.rowKey ?? null,
      rowIndex: loadedPrompt?.rowIndex ?? null,
      text: withoutCutReference(prompt.preview),
      createdAt: prompt.created_at ?? undefined,
      imageCount: prompt.image_count,
      attachmentCount: prompt.attachment_count,
    };
  });
  const listed = new Set(prompts.map((prompt) => prompt.id));
  for (const mark of loaded) {
    if (mark.messageDbId === undefined || !listed.has(mark.messageDbId)) marks.push(mark);
  }
  return marks;
}

/**
 * Whether the server list has drifted from the transcript: a persisted prompt
 * it doesn't list (sent after the fetch), or a listed prompt newer than the
 * newest loaded one that no history gap holds either (removed by a rewind — the
 * newest history is always loaded). Returns a signature of the drift so a refetch is tried once per
 * distinct drift, or null when the list is current.
 */
export function promptListDrift(
  prompts: readonly SessionPrompt[] | undefined,
  loaded: readonly UserMessageMark[],
  gaps: readonly HistoryGap[],
): string | null {
  if (!prompts) return null;
  const listed = new Set(prompts.map((prompt) => prompt.id));
  const loadedIds = loaded.flatMap((mark) =>
    mark.messageDbId === undefined ? [] : [mark.messageDbId],
  );
  const unlisted = loadedIds.filter((id) => !listed.has(id));
  const newestLoaded = loadedIds.length > 0 ? Math.max(...loadedIds) : null;
  const unloaded = (id: number): boolean =>
    gaps.some(({ afterId, beforeId }) => id < beforeId && (afterId === null || id > afterId));
  const stale = prompts.flatMap(({ id }) =>
    newestLoaded !== null && id > newestLoaded && !unloaded(id) ? [id] : [],
  );
  if (unlisted.length === 0 && stale.length === 0) return null;
  return `${unlisted.join(",")}|${stale.join(",")}`;
}

function sameMark(a: UserMessageMark, b: UserMessageMark): boolean {
  return (
    a.key === b.key &&
    a.rowKey === b.rowKey &&
    a.rowIndex === b.rowIndex &&
    a.text === b.text &&
    a.createdAt === b.createdAt &&
    a.imageCount === b.imageCount &&
    a.attachmentCount === b.attachmentCount
  );
}

/**
 * Returns `previous` when `next` describes the same marks, so the rail keeps a
 * stable array identity across streaming chunks that never touch a prompt.
 */
export function reuseMarksIfEqual(
  previous: UserMessageMark[],
  next: UserMessageMark[],
): UserMessageMark[] {
  if (previous.length !== next.length) return next;
  for (let i = 0; i < next.length; i += 1) {
    if (!sameMark(previous[i], next[i])) return next;
  }
  return previous;
}

/**
 * Where each prompt sits along the loaded rows. A loaded prompt sits on its
 * row. An unloaded one sits on the history gap row that stands in for it — the
 * first gap after the loaded row preceding it, when no loaded prompt comes
 * between — or else just after that row: before the whole window when it is
 * older history, or after the session's first prompt, which the server ships
 * ahead of the window as an anchor.
 */
export function markPositions(
  marks: readonly UserMessageMark[],
  gapRows: readonly number[] = [],
): number[] {
  let previousRow = -1;
  let nextLoadedRow = Infinity;
  return marks.map((mark, index) => {
    if (mark.rowIndex !== null) {
      previousRow = mark.rowIndex;
      nextLoadedRow = Infinity;
      return mark.rowIndex;
    }
    if (nextLoadedRow === Infinity) nextLoadedRow = nextLoadedRowAfter(marks, index);
    const gapRow = gapRows.find((row) => row > previousRow);
    return gapRow !== undefined && gapRow < nextLoadedRow ? gapRow : previousRow + 0.5;
  });
}

function nextLoadedRowAfter(marks: readonly UserMessageMark[], index: number): number {
  for (let i = index + 1; i < marks.length; i += 1) {
    const row = marks[i]?.rowIndex;
    if (row != null) return row;
  }
  return Infinity;
}

/** Index of the prompt whose turn contains `row`, or -1 ({@link markPositions}). */
export function markIndexAtRow(positions: readonly number[], row: number): number {
  let found = -1;
  for (let i = 0; i < positions.length && positions[i] <= row; i += 1) found = i;
  return found;
}

/**
 * Index of the closest prompt before (`-1`) or after (`1`) `row`, or -1 —
 * unloaded prompts included, so the keyboard can walk into unloaded history.
 */
export function adjacentMarkIndex(
  positions: readonly number[],
  row: number,
  direction: -1 | 1,
): number {
  if (direction === 1) return positions.findIndex((position) => position > row);
  return positions.findLastIndex((position) => position < row);
}

/** Maps a 0–1 position along the rail to the tick drawn there. */
export function markIndexAtFraction(fraction: number, count: number): number {
  if (count <= 0) return -1;
  const clamped = Math.min(Math.max(fraction, 0), 0.999_999);
  return Math.floor(clamped * count);
}
