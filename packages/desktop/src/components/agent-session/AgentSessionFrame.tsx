import { useUiTranslation } from "@/lib/i18n/ui";
import { memo, type ComponentType, type ReactElement, type ReactNode, type RefObject } from "react";
import type { LucideProps } from "lucide-react";
import { cn } from "@/lib/utils";
import type { AgentBlockData } from "@/types/agent-block";
import type { LiveAgentStatus } from "@/types/agent";
import type { AgentSessionProps } from "./types";
import { CollapsibleHeader } from "./CollapsibleHeader";
import type { BadgeConfig } from "./CollapsibleHeader";
import { SessionHint } from "./SessionHint";
import {
  AgentSessionHistoryFailure,
  useHasHistoryLoadFailure,
  useIsHistoryLoading,
} from "./AgentSessionHistoryFailure";
import { TranscriptLoading } from "./TranscriptLoading";
import { STREAM_DISSOLVE_PROPS } from "./stream-fade";

interface AgentSessionFrameProps extends Pick<
  AgentSessionProps,
  | "collapsible"
  | "className"
  | "navAgentIndex"
  | "maximized"
  | "onMarkDone"
  | "resumable"
  | "onResume"
  | "canDelete"
  | "onDelete"
  | "onToggleMaximize"
> {
  containerRef: RefObject<HTMLDivElement | null>;
  headerRef: RefObject<HTMLDivElement | null>;
  isOpen: boolean;
  isIdle: boolean;
  status: LiveAgentStatus;
  blocks: AgentBlockData[];
  streamContent: ReactNode;
  /** Above the full-page transcript, outside its scroller (notices about the whole conversation). */
  topContent?: ReactNode;
  bottomContent: ReactNode;
  onToggle: () => void;
  IconComponent: ComponentType<LucideProps>;
  badge: BadgeConfig;
  displayLabel: string;
  /** Session whose history-load failure replaces the empty state. */
  wsSessionId?: string;
}

export const AgentSessionFrame = memo(function AgentSessionFrame({
  containerRef,
  headerRef,
  collapsible,
  className,
  navAgentIndex,
  maximized,
  isOpen,
  isIdle,
  status,
  blocks,
  streamContent,
  topContent,
  bottomContent,
  onToggle,
  IconComponent,
  badge,
  displayLabel,
  onMarkDone,
  resumable,
  onResume,
  canDelete,
  onDelete,
  onToggleMaximize,
  wsSessionId,
}: AgentSessionFrameProps): ReactElement {
  const { t } = useUiTranslation();
  const historyFailed = useHasHistoryLoadFailure(wsSessionId);
  // An empty transcript whose history is still on its way is not a new
  // conversation: it must not flash the empty state before its messages.
  const historyLoading = useIsHistoryLoading(wsSessionId) && !historyFailed;
  if (!collapsible) {
    return (
      <div ref={containerRef} className={cn("flex h-full flex-col", className)}>
        {topContent}
        <TranscriptArea
          isIdle={isIdle}
          historyFailed={historyFailed}
          historyLoading={historyLoading}
          wsSessionId={wsSessionId}
          streamContent={streamContent}
        />
        {bottomContent}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={cn(
        "flex flex-col rounded-lg border border-border bg-background",
        isOpen && maximized && "flex-1 min-h-0",
        isOpen && !maximized && "h-[60vh] min-h-0 shrink-0 overflow-hidden",
        !isOpen && "shrink-0",
        className,
      )}
      {...(navAgentIndex != null ? { "data-agent-container": navAgentIndex } : {})}
    >
      <CollapsibleHeader
        headerRef={headerRef}
        onToggle={onToggle}
        isOpen={isOpen}
        IconComponent={IconComponent}
        badge={badge}
        displayLabel={displayLabel}
        navAgentIndex={navAgentIndex}
        onMarkDone={onMarkDone}
        resumable={resumable}
        onResume={onResume}
        canDelete={canDelete}
        onDelete={onDelete}
        maximized={maximized}
        onToggleMaximize={onToggleMaximize}
      />

      {isOpen && (
        <>
          {blocks.length === 0 && status === "idle" ? (
            <div className="flex flex-1 items-center justify-center border-t border-border/30 p-6 text-sm text-muted-foreground">
              {historyFailed ? (
                <AgentSessionHistoryFailure sessionId={wsSessionId} variant="empty" />
              ) : (
                t("conversation.stream.agentSessionFrame.noOutputYet", "No output yet")
              )}
            </div>
          ) : (
            // Bottom padding omitted for the same reason as the full-page
            // branch above: the dissolve owns this edge.
            <div
              {...STREAM_DISSOLVE_PROPS}
              className="flex-1 min-h-0 border-t border-border/30 px-3"
            >
              {streamContent}
            </div>
          )}
          {bottomContent}
        </>
      )}
    </div>
  );
});

/**
 * The full-page transcript's box. Its right padding is narrow so the scrollbar
 * keeps the pane's edge, clear of a split's resize handle hit area (8px on
 * either side of it); the rows keep their distance inside the scroller, so a
 * wheel turned beside them still scrolls it (stream-column.css).
 */
const TRANSCRIPT_AREA_CLASS = cn(
  "flex-1 min-h-0 pr-2",
  // The reading column, centred: every row keeps to it.
  "[--stream-column:64rem]",
  // The rows' distance from the box's left edge and from the scrollbar's lane.
  "[--stream-inline-start:16px] [--stream-inline-end:8px]",
  // The transcript fades out under the tab strip too, over this height
  // (stream-dissolve.css); what floats at the top stands below it.
  "[--stream-top-fade:12px]",
  // The lane: the platform's scrollbar, classic (15px) or overlay (13px from
  // the edge once hovered). A touch screen's scroll indicator is a hairline
  // at the edge: the rows keep the screen's width. By the pointer, not the
  // phone layout, which a narrow desktop window gets too.
  "[--stream-scrollbar-lane:16px] pointer-coarse:[--stream-scrollbar-lane:4px]",
  // The padding, lane and inline end hold no row: the dissolve leaves them be,
  // and the scrollbar in them (stream-dissolve.css).
  "[--stream-dissolve-keep:32px] pointer-coarse:[--stream-dissolve-keep:20px]",
);

/** The full-page transcript: loading, empty state, load failure, or the stream. */
function TranscriptArea({
  isIdle,
  historyFailed,
  historyLoading,
  wsSessionId,
  streamContent,
}: {
  isIdle: boolean;
  historyFailed: boolean;
  historyLoading: boolean;
  wsSessionId: string | undefined;
  streamContent: ReactNode;
}): ReactElement {
  if (isIdle && historyLoading) return <TranscriptLoading />;
  if (isIdle) {
    // `min-h-0` matters as much here as on the stream branch below: a bare
    // `flex-1` takes an automatic minimum size equal to its content, so on
    // a short viewport (phone + on-screen keyboard) the hint card refused
    // to shrink, crushed the composer, and shoved the prompt's bottom and
    // send button off-screen. With `min-h-0` the hint yields first — its
    // `flex-basis: 0` means the composer keeps its natural size — and the
    // inner `min-h-full` wrapper keeps the card centred when there IS room
    // while letting it scroll from the top when there isn't (centring
    // directly on a scroll container clips the overflow out of reach).
    // The padding sits on that inner wrapper so the scroller can collapse
    // to 0px: on the outer box it was 48px the composer could never have.
    return (
      <div data-empty-conversation className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex min-h-full items-center justify-center px-4 pt-4 pb-8">
          {historyFailed ? (
            <AgentSessionHistoryFailure sessionId={wsSessionId} variant="empty" />
          ) : (
            <SessionHint />
          )}
        </div>
      </div>
    );
  }
  // No vertical padding: the scroller clips at this box's edges, so padding
  // would cut the transcript short of them. At the bottom the dissolve is
  // anchored to the box's edge; at the top the transcript scrolls up to the
  // tab strip's divider. The room above the first row and under the last one
  // lives inside the scroller (`STREAM_TOP_GAP_PX`, `STREAM_BOTTOM_GAP_PX`).
  return (
    <div {...STREAM_DISSOLVE_PROPS} className={TRANSCRIPT_AREA_CLASS}>
      {streamContent}
    </div>
  );
}
