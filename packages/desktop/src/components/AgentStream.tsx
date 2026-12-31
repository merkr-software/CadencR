import { useUiTranslation } from "@/lib/i18n/ui";
import { memo, useCallback, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import type { AgentBlockData } from "@/types/agent-block";
import { cn } from "@/lib/utils";
import "./agent-session/stream-column.css";
import { AgentStreamItem } from "./agent-session/AgentStreamItem";
import { STREAM_BOTTOM_GAP_PX } from "./agent-session/stream-fade";
import { CompactFlowRow } from "./agent-session/CompactFlowRow";
import { HistoryGapRow } from "./agent-session/HistoryGapRow";
import { LaunchRow } from "./agent-session/launch/LaunchRow";
import type { HistoryGapStatus } from "./agent-session/useHistoryGapFiller";
import {
  flowStreamingBlockId,
  liveDisplayItemKey,
  replyOpenerBlockId,
} from "@/lib/agent-stream-display";
import { cursorSpaceAbove, STREAM_TOP_GAP_PX } from "@/lib/stream-rhythm";
import { AgentStreamTools } from "./agent-session/AgentStreamTools";
import type { MessageNavigatorControls } from "./agent-session/useMessageNavigator";
import type { DisplayItem, HistoryGap } from "@/types/agent-stream";
import { NO_HISTORY_GAPS } from "@/stores/ws-history-gaps";
import { useAgentStreamRows } from "./useAgentStreamData";
import type { TurnLifecycle } from "@/stores/ws-turn-lifecycle";
import type { TurnClock } from "@/lib/turn-clock";
import { TurnProgressCursor } from "./agent-session/TurnProgressCursor";
import { TranscriptList } from "./transcript-list/TranscriptList";
import type { TranscriptScroll } from "./transcript-list/transcript-scroll";
import { useStreamingBlockId } from "@/hooks/useStreamingBlockId";
import type { AgentVerbosityMode } from "@/lib/agent-verbosity";
import { VisualCarrierIndexProvider } from "./visuals/visual-carrier-index";
import type { VisualCarrierIndex } from "@/lib/visual-artifact";

/** What the rows and the footer read besides their own row. */
interface StreamContext {
  showStreamingIndicator: boolean;
  /**
   * Block id of the *currently* streaming item, or null when the session is
   * idle. Rows get it as a per-block `isStreaming` flag, so only those whose
   * flag flips bust their `React.memo`: older rows stay stable across chunks.
   */
  streamingBlockId: string | null;
  /** The streaming block that opens the reply: its first chunk skips the fade. */
  openerBlockId: string | null;
  lifecycle?: TurnLifecycle;
  workingLabel: string;
  /** Live turn clock: the cursor ticks its elapsed time itself. */
  workingClock: TurnClock | null;
  /** Block holding the active search match: a compact run holding it unfolds. */
  searchBlockId: string | null;
  /** Key of the last row while the turn runs: a compact run there may still take steps. */
  liveItemKey: string | null;
  /** Padding above the working cursor, one gap under the last row. */
  cursorSpaceAbove: number;
  /** Which history gap row is loading or failed; null where gaps never fill. */
  gapStatus: HistoryGapStatus | null;
  /** The launch row says what the turn is doing: the cursor stays out of its way. */
  launching: boolean;
}

interface AgentStreamProps {
  blocks: AgentBlockData[];
  /**
   * Pre-filtered subset of `blocks` excluding subagent children. When
   * provided, AgentStream uses it directly instead of recomputing the filter
   * on every render — the WS store maintains it incrementally. When omitted,
   * the stream falls back to filtering `blocks` itself.
   */
  rootBlocks?: AgentBlockData[];
  /**
   * Map from a tool_call's `toolUseId` to its `tool_result` block. Same
   * deal: provided by the WS store incrementally, falls back to a derived
   * map when omitted.
   */
  toolResultMap?: Map<string, AgentBlockData>;
  /** Whether the agent is currently streaming */
  isStreaming?: boolean;
  /**
   * Whether the last turn is still in flight (status !== "idle"), including
   * question/permission pauses. Distinct from `isStreaming` (tokens arriving):
   * summary mode keeps the turn live off this signal, not `isStreaming`.
   * Defaults to `isStreaming` when omitted.
   */
  turnActive?: boolean;
  showStreamingIndicator?: boolean;
  lifecycle?: TurnLifecycle;
  workingLabel?: string;
  /** When set, the cursor shows this turn's live "Working · model · 12s" label. */
  workingClock?: TurnClock | null;
  /** Base path to strip from file paths in diffs */
  basePath?: string;
  /** The transcript's scroll owner, held by the session (`useAgentSessionScroll`). */
  transcript: TranscriptScroll;
  /** Saved history not loaded yet: each gap renders as a row between the rows around it. */
  historyGaps?: HistoryGap[];
  /** Fill state of those rows (`useHistoryGapFiller`). */
  historyGapStatus?: HistoryGapStatus | null;
  verbosityMode?: AgentVerbosityMode;
  /**
   * "Summary mode": collapse each turn's tool calls into a single recap block
   * (per-tool counts) followed by the turn's text. Independent of
   * `verbosityMode`. See `collapseTurnsToSummary`.
   */
  summaryMode?: boolean;
  /**
   * Enables the ⌘F find-in-conversation bar. Passed down as the agent-tab
   * focus gate so search only binds/opens for the visible feature workspace.
   */
  searchEnabled?: boolean;
  /** Scroll hooks for the prompt rail; null/absent hides it (Settings → Appearance → Agent transcript). */
  messageNavigator?: MessageNavigatorControls | null;
  /**
   * Keep the prompt rail's lane beside the rows, the rail drawn or not: a rail
   * that comes and goes with the focus must not wrap the text anew.
   */
  railLane?: boolean;
  /** Loads a message still in unloaded history, for a "show in the conversation". */
  loadMessage?: ((messageId: number) => Promise<boolean>) | null;
  /** Tell under the first prompt how the conversation gets ready (`LaunchRow`). */
  showsLaunch?: boolean;
}

// The spacer is unconditional and lives inside the list rather than as padding
// on the wrapper: the composer's fade band sits on the scroller's clip edge, so
// anything that comes to rest against that edge rests under the ramp. Keeping
// the gap here means the transcript scrolls *through* the fade while a settled
// last message stays clear of it.
const STREAM_BOTTOM_GAP_STYLE: CSSProperties = {
  height: `calc(${STREAM_BOTTOM_GAP_PX}px + var(--stream-end-room, 0px))`,
};

const StreamFooter = memo(function StreamFooter({ context }: { context: StreamContext }) {
  return (
    <>
      {context.showStreamingIndicator && (
        <TurnProgressCursor
          lifecycle={context.lifecycle}
          label={context.workingLabel}
          clock={context.workingClock}
          spaceAbove={context.cursorSpaceAbove}
          onlyRetries={context.launching}
        />
      )}
      <div aria-hidden data-stream-end-gap style={STREAM_BOTTOM_GAP_STYLE} />
    </>
  );
});

// Rows hang their gaps below them (`stream-rhythm.ts`): the first row's room
// above is the list's, so a history page loading above it moves nothing.
const STREAM_TOP_GAP_STYLE: CSSProperties = { height: STREAM_TOP_GAP_PX };
const STREAM_HEADER = <div aria-hidden style={STREAM_TOP_GAP_STYLE} />;

/**
 * No rows yet: only the working cursor, while a turn runs, where the first row
 * will stand (the reading column, `STREAM_TOP_GAP_PX` under the top).
 */
function EmptyStream({ context }: { context: StreamContext }) {
  return (
    <div className="stream-column-track pt-6 pl-[var(--stream-inline-start,0px)]">
      {context.showStreamingIndicator && (
        <TurnProgressCursor
          lifecycle={context.lifecycle}
          label={context.workingLabel}
          clock={context.workingClock}
        />
      )}
    </div>
  );
}

/**
 * A container as wide as the scroller: the rows measure its scrollbar gutter
 * and their column against it (stream-column.css). `railLane` gives the rail a
 * lane beside the scrollbar's (`--stream-inline-end`). Its rows read which
 * visual calls draw their visual from it.
 */
function StreamColumn({
  visuals,
  railLane,
  children,
}: {
  visuals: VisualCarrierIndex;
  railLane: boolean;
  children: ReactNode;
}) {
  return (
    <VisualCarrierIndexProvider value={visuals}>
      <div
        className={cn(
          "relative h-full [container-type:inline-size]",
          railLane && "[--stream-inline-end:20px]",
        )}
        data-rich-copy="true"
      >
        {children}
      </div>
    </VisualCarrierIndexProvider>
  );
}

function useStreamContext({
  showStreamingIndicator,
  streamingBlockId,
  openerBlockId,
  lifecycle,
  workingLabel,
  workingClock,
  searchBlockId,
  liveItemKey,
  cursorSpaceAbove,
  gapStatus,
  launching,
}: StreamContext): StreamContext {
  return useMemo(
    () => ({
      showStreamingIndicator,
      streamingBlockId,
      openerBlockId,
      lifecycle,
      workingLabel,
      workingClock,
      searchBlockId,
      liveItemKey,
      cursorSpaceAbove,
      gapStatus,
      launching,
    }),
    [
      showStreamingIndicator,
      streamingBlockId,
      openerBlockId,
      lifecycle,
      workingLabel,
      workingClock,
      searchBlockId,
      liveItemKey,
      cursorSpaceAbove,
      gapStatus,
      launching,
    ],
  );
}

function useAgentStreamItemRenderer(
  basePath: string | undefined,
  toolResultMap: Map<string, AgentBlockData>,
  verbosityMode: AgentVerbosityMode,
  context: StreamContext,
): (item: DisplayItem) => ReactNode {
  return useCallback(
    (item: DisplayItem) => {
      if (item.kind === "gap") {
        return (
          <HistoryGapRow gap={item.gap} status={context.gapStatus} spaceBelow={item.spaceBelow} />
        );
      }
      if (item.kind === "launch") {
        return (
          <LaunchRow live={item.live} clock={context.workingClock} spaceBelow={item.spaceBelow} />
        );
      }
      if (item.kind === "flow") {
        const target = context.searchBlockId;
        const reveal = target && item.blocks.some((block) => block.id === target);
        return (
          <CompactFlowRow
            blocks={item.blocks}
            basePath={basePath}
            revealBlockId={reveal ? target : undefined}
            toolResultMap={toolResultMap}
            streamingBlockId={flowStreamingBlockId(item.blocks, context.streamingBlockId)}
            live={context.liveItemKey === item.key}
            spaceBelow={item.spaceBelow}
          />
        );
      }
      return (
        <AgentStreamItem
          block={item.block}
          isStreaming={context.streamingBlockId === item.block.id}
          revealFirstChunk={context.openerBlockId === item.block.id}
          basePath={basePath}
          toolResultMap={toolResultMap}
          verbosityMode={verbosityMode}
          spaceBelow={item.spaceBelow}
        />
      );
    },
    [basePath, context, toolResultMap, verbosityMode],
  );
}

export const AgentStream = memo(function AgentStream({
  blocks,
  rootBlocks: rootBlocksProp,
  toolResultMap: toolResultMapProp,
  isStreaming,
  turnActive,
  showStreamingIndicator = true,
  lifecycle,
  workingLabel,
  workingClock = null,
  basePath,
  transcript,
  historyGaps = NO_HISTORY_GAPS,
  historyGapStatus = null,
  verbosityMode = "maximal",
  summaryMode = false,
  searchEnabled = false,
  messageNavigator = null,
  railLane = false,
  loadMessage = null,
  showsLaunch = false,
}: AgentStreamProps) {
  const { t } = useUiTranslation();
  const { toolResultMap, visuals, displayBlocks, displayItems, launching } = useAgentStreamRows(
    blocks,
    {
      rootBlocks: rootBlocksProp,
      toolResultMap: toolResultMapProp,
      summaryMode,
      turnActive,
      isStreaming,
      verbosityMode,
      historyGaps,
      showsLaunch,
    },
  );

  const [searchBlockId, setSearchBlockId] = useState<string | null>(null);
  const streamingBlockId = useStreamingBlockId(displayBlocks, !!isStreaming);
  const context = useStreamContext({
    showStreamingIndicator,
    streamingBlockId,
    openerBlockId: replyOpenerBlockId(displayBlocks, streamingBlockId),
    lifecycle,
    workingLabel: workingLabel ?? t("conversation.stream.status.working", "Working"),
    workingClock,
    searchBlockId,
    liveItemKey: liveDisplayItemKey(displayItems, turnActive ?? !!isStreaming),
    cursorSpaceAbove: cursorSpaceAbove(displayItems.at(-1), visuals),
    gapStatus: historyGapStatus,
    launching,
  });
  const renderItem = useAgentStreamItemRenderer(basePath, toolResultMap, verbosityMode, context);
  const footer = useMemo(() => <StreamFooter context={context} />, [context]);

  if (displayItems.length === 0) return <EmptyStream context={context} />;

  return (
    <StreamColumn visuals={visuals} railLane={railLane}>
      <AgentStreamTools
        items={displayItems}
        toolResultMap={toolResultMap}
        transcript={transcript}
        shortcutsEnabled={searchEnabled}
        messageNavigator={messageNavigator}
        loadMessage={loadMessage}
        onSearchBlockChange={setSearchBlockId}
      />
      <TranscriptList
        scroll={transcript}
        items={displayItems}
        renderItem={renderItem}
        header={STREAM_HEADER}
        footer={footer}
      />
    </StreamColumn>
  );
});
