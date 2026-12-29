import {
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  type AnimationEvent,
  type CSSProperties,
  type ReactElement,
} from "react";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { useUiTranslation } from "@/lib/i18n/ui";
import { leavesLaunchRecord, type LaunchPlace } from "@/lib/launch/launch-plan";
import type { TurnClock } from "@/lib/turn-clock";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { useAgentSessionContext } from "../agent-session-context";
import { agentStageLabel, placeLabel } from "./launch-labels";
import { LaunchAgentRow } from "./LaunchAgentRow";
import { recordOrigin } from "./launch-geometry";
import { isForked, LaunchGraph } from "./LaunchGraph";
import { LaunchOutputLine } from "./LaunchOutputLine";
import { LaunchRecord } from "./LaunchRecord";
import { useAgentStart, useConversationLaunch } from "./useConversationLaunch";
import { useFirstRowEntrance } from "./useLaunchMotion";

interface LaunchRowProps {
  /** The first turn has shown nothing yet: the graph stands in for the working cursor. */
  live: boolean;
  clock: TurnClock | null;
  /** Padding under what the row shows, from the transcript's rhythm. */
  spaceBelow?: number;
}

/**
 * The transcript's row under a conversation's first message: how the working
 * copy, its setup and the agent get ready, then the line that sums it up.
 */
export const LaunchRow = memo(function LaunchRow(props: LaunchRowProps): ReactElement | null {
  const { wsSessionId, featureId, projectId } = useAgentSessionContext();
  if (wsSessionId === null || featureId === null) return null;
  return (
    <ConversationLaunchRow
      {...props}
      sessionId={wsSessionId}
      featureId={featureId}
      projectId={projectId ?? null}
    />
  );
});

function ConversationLaunchRow({
  live,
  clock,
  spaceBelow,
  sessionId,
  featureId,
  projectId,
}: LaunchRowProps & {
  sessionId: string;
  featureId: number;
  projectId: number | null;
}): ReactElement {
  const { place, trunk } = useConversationLaunch({ sessionId, featureId, projectId, live });
  const retryWorktreeSetup = useWsSessionStore((state) => state.retryWorktreeSetup);
  const retry = useCallback(() => retryWorktreeSetup(sessionId), [retryWorktreeSetup, sessionId]);
  const output = useMemo(() => <LaunchOutputLine sessionId={sessionId} />, [sessionId]);
  const agent = useCallback(
    (lane: number) => (
      <LaunchAgentRow sessionId={sessionId} place={place} lane={lane} clock={clock} />
    ),
    [clock, place, sessionId],
  );
  const row = useRef<HTMLDivElement>(null);
  useFirstRowEntrance(row, live);
  // Folding here, not opened from the history: the record leaves the graph.
  const [entering, setEntering] = useState(live);
  if (live && !entering) setEntering(true);
  // Over once its longest animation is: a part of the line that comes later,
  // like the setup's final time, must not play the entrance again.
  const endEntrance = useCallback((event: AnimationEvent) => {
    if (event.animationName === "launch-record-label") setEntering(false);
  }, []);
  const recorded = !live && leavesLaunchRecord(place);
  const origin = recordOrigin(isForked(place, trunk));
  // The graph folds over the record, which is at its own place from the start.
  // The section clips what it folds: its box is wider than the rows, so a node
  // landing on the left edge keeps its shape.
  return (
    <div ref={row} className="launch-fold -mx-3" data-launch={live ? "live" : "settled"}>
      {live && <LaunchAnnouncement sessionId={sessionId} place={place} />}
      <CollapsibleSection open={live}>
        <div
          className="launch-handoff px-3 pb-2"
          data-leaving={live ? undefined : recorded ? "record" : "all"}
        >
          <LaunchGraph
            place={place}
            trunk={trunk}
            output={output}
            agent={agent}
            live
            onRetrySetup={retry}
          />
        </div>
      </CollapsibleSection>
      {recorded && (
        <div
          className="launch-record-place min-w-0 px-3"
          data-entering={entering || undefined}
          onAnimationEnd={endEntrance}
          style={
            {
              paddingBottom: spaceBelow,
              "--launch-from-x": `${origin.x}px`,
              "--launch-from-y": `${origin.y}px`,
            } as CSSProperties
          }
        >
          <LaunchRecord
            place={place}
            trunk={trunk}
            output={output}
            sessionId={sessionId}
            featureId={featureId}
            onRetrySetup={retry}
          />
        </div>
      )}
    </div>
  );
}

/** The step under way, for screen readers: said once each, never the clock. */
function LaunchAnnouncement({ sessionId, place }: { sessionId: string; place: LaunchPlace }) {
  const { t } = useUiTranslation();
  const { stage } = useAgentStart(sessionId, place);
  return (
    <p role="status" className="sr-only">
      {stage === "waiting" ? placeLabel(place, t) : agentStageLabel(stage, place, t)}
    </p>
  );
}
