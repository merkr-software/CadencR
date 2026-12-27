import { memo, type ReactNode } from "react";
import { Loader2Icon } from "lucide-react";
import { useTurnWorkingLabel } from "@/components/TurnWorkingLabel";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { TurnClock } from "@/lib/turn-clock";
import { cn } from "@/lib/utils";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { isTurnInProgress, type TurnLifecycle } from "@/stores/ws-turn-lifecycle";
import { useStreamSessionId } from "./agent-session-context";

/**
 * The line under the transcript's last row that says what the agent is doing.
 * No inline padding: it sits on the transcript's left edge. In the transcript
 * it stands where the turn's closing line will, one gap under the last row
 * (`cursorSpaceAbove`).
 */
function CursorLine({
  spaceAbove,
  className,
  role,
  children,
}: {
  spaceAbove: number | undefined;
  className: string;
  role?: "status";
  children: ReactNode;
}) {
  return (
    <div
      role={role}
      className={cn("flex gap-2 pb-2 text-xs", spaceAbove === undefined && "pt-2", className)}
      style={spaceAbove === undefined ? undefined : { paddingTop: spaceAbove }}
    >
      {children}
    </div>
  );
}

const StreamingCursor = memo(function StreamingCursor({
  label,
  spaceAbove,
}: {
  label: string;
  spaceAbove: number | undefined;
}) {
  return (
    <CursorLine spaceAbove={spaceAbove} className="items-center text-primary">
      <span className="animate-pulse">█</span>
      {/* One line, as the closing line: in a narrow pane a longer time would wrap. */}
      <span className="min-w-0 truncate font-medium tabular-nums">{label}</span>
    </CursorLine>
  );
});

/** Quiet "Reconnecting…" line while the provider retries a dropped stream. */
const RetryCursor = memo(function RetryCursor({
  reason,
  spaceAbove,
}: {
  reason: string | undefined;
  spaceAbove: number | undefined;
}) {
  const { t } = useUiTranslation();
  return (
    <CursorLine role="status" spaceAbove={spaceAbove} className="text-muted-foreground">
      <Loader2Icon className="mt-px size-3.5 shrink-0 animate-spin" aria-hidden />
      <p className="min-w-0 break-words tabular-nums">
        <span className="mr-2 font-medium text-foreground">
          {t("conversation.stream.agentSessionStreamNotice.reconnecting", "Reconnecting…")}
        </span>
        {reason}
      </p>
    </CursorLine>
  );
});

/**
 * The transcript's "Working" cursor while a turn is in progress. While the
 * provider's stream is degraded, the retry takes its place: the turn is waiting
 * on it, or already ended and about to be resumed. Driven by
 * `session.stream_status`, cleared by `recovered`, the turn's end or error, and
 * a lost connection.
 */
export const TurnProgressCursor = memo(function TurnProgressCursor({
  lifecycle,
  label,
  clock,
  spaceAbove,
  onlyRetries = false,
}: {
  lifecycle?: TurnLifecycle;
  label: string;
  clock: TurnClock | null;
  /** Padding above the cursor under the transcript's last row; none in an empty one. */
  spaceAbove?: number;
  /** Another row says what the turn is doing (`LaunchRow`): show a retry only. */
  onlyRetries?: boolean;
}) {
  const sessionId = useStreamSessionId();
  const health = useWsSessionStore((state) =>
    sessionId ? state.sessions[sessionId]?.streamHealth : undefined,
  );
  // The 1 Hz tick lives here, at the leaf (see `useAgentSessionDisplay`).
  const liveLabel = useTurnWorkingLabel(!onlyRetries && isTurnInProgress(lifecycle) ? clock : null);
  if (health?.state === "degraded") {
    return <RetryCursor reason={health.reason} spaceAbove={spaceAbove} />;
  }
  if (onlyRetries || !isTurnInProgress(lifecycle)) return null;
  return <StreamingCursor label={clock ? liveLabel : label} spaceAbove={spaceAbove} />;
});
