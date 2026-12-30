import { memo, useRef, type ReactElement, type ReactNode } from "react";
import { RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { LaunchPlace, LaunchSetup } from "@/lib/launch/launch-plan";
import { formatTurnDuration } from "@/lib/turn-clock";
import { cn } from "@/lib/utils";
import {
  forkPath,
  laneX,
  nodeGap,
  outPath,
  ROW_PX,
  throughPath,
  type NodeSize,
} from "./launch-geometry";
import { placeLabel, setupLabel, setupProgress } from "./launch-labels";
import { LaunchCommandRows } from "./LaunchCommandRows";
import { LaunchElapsed } from "./LaunchElapsed";
import { LaunchRailRow } from "./LaunchRail";
import { LaunchSwap } from "./LaunchSwap";
import { useRowGlide } from "./useLaunchMotion";
import "./launch.css";

interface LaunchGraphProps {
  place: LaunchPlace;
  /** The branch left behind, or the one the project folder is on. */
  trunk: string | null;
  /** What the setup command under way prints. */
  output?: ReactNode;
  /** The agent's row, on the same lane as the place it starts in. */
  agent?: (lane: number) => ReactNode;
  /** The launch is under way: the drawing moves, a long setup is cut short. */
  live?: boolean;
  onRetrySetup?: () => void;
}

/**
 * A conversation's launch as the branch it makes: the trunk, the working copy
 * forked from it, then two lanes side by side, since the agent does not wait
 * for the setup commands.
 */
export const LaunchGraph = memo(function LaunchGraph({
  place,
  trunk,
  output,
  agent,
  live = false,
  onRetrySetup,
}: LaunchGraphProps): ReactElement {
  const { t } = useUiTranslation();
  const list = useRef<HTMLOListElement>(null);
  useRowGlide(list, live);
  const forked = isForked(place, trunk);
  const lane = forked ? 1 : 0;
  const { setup } = place;
  return (
    <ol
      ref={list}
      aria-label={t("conversation.launch.label", "Conversation launch")}
      className="launch-graph text-xs"
      data-motion={live || undefined}
    >
      {forked && (
        <LaunchRailRow
          lane={0}
          size="dot"
          state="idle"
          edges={[{ path: outPath(0, ROW_PX, "dot") }]}
        >
          <LaunchBranch name={trunk} />
        </LaunchRailRow>
      )}
      {forked && <LaunchTrunk />}
      <LaunchPlaceRow
        place={place}
        branch={place.kind === "project" ? trunk : place.branch}
        lane={lane}
        leadsOn={setup !== null || agent !== undefined}
      />
      {setup && (
        <LaunchSetupRow
          setup={setup}
          lane={lane + 1}
          passesBy={agent !== undefined}
          onRetry={onRetrySetup}
        />
      )}
      {setup && (
        <LaunchCommandRows
          setup={setup}
          lane={lane + 1}
          passesBy={agent !== undefined}
          all={!live}
          output={output}
        />
      )}
      {agent?.(lane)}
      {agent && place.ready && (
        <LaunchComet size={placeSize(place)} lane={lane} rowsAbove={forked ? ROW_PX : 0} />
      )}
    </ol>
  );
});

/** Whether the working copy leaves the branch it comes from, on a lane of its own. */
export function isForked(place: LaunchPlace, trunk: string | null): trunk is string {
  return trunk !== null && place.kind !== "project" && !place.reused;
}

export function LaunchBranch({
  name,
  className,
}: {
  name: string;
  className?: string;
}): ReactElement {
  return (
    <span
      title={name}
      className={cn("min-w-0 truncate font-mono text-[11px] text-muted-foreground", className)}
    >
      {name}
    </span>
  );
}

export function LaunchError({
  error,
  className,
}: {
  error: string;
  className?: string;
}): ReactElement {
  return (
    <span title={error} className={cn("min-w-0 truncate text-[var(--acc-red)]", className)}>
      {error}
    </span>
  );
}

/** The trunk fades out past the fork. */
function LaunchTrunk(): ReactElement {
  return (
    <li
      aria-hidden
      className="launch-trunk"
      style={{ left: laneX(0) - 0.75, top: ROW_PX, height: ROW_PX * 1.4 }}
    />
  );
}

function placeState({ ready, error }: LaunchPlace): "active" | "done" | "error" {
  if (error !== null) return "error";
  return ready ? "done" : "active";
}

/** The project folder is a place, not a step. */
const placeSize = ({ kind }: LaunchPlace): NodeSize => (kind === "project" ? "dot" : "step");

function LaunchPlaceRow({
  place,
  branch,
  lane,
  leadsOn,
}: {
  place: LaunchPlace;
  branch: string | null;
  lane: number;
  leadsOn: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const size = placeSize(place);
  return (
    <LaunchRailRow
      lane={lane}
      size={size}
      state={place.kind === "project" ? "idle" : placeState(place)}
      edges={[
        ...(lane > 0
          ? [
              {
                path: forkPath(lane, ROW_PX, size),
                lit: placeState(place) === "active",
                curved: true,
              },
            ]
          : []),
        ...(leadsOn ? [{ path: outPath(lane, ROW_PX, size) }] : []),
      ]}
      delayMs={lane > 0 ? 110 : 0}
      isPlace
    >
      <LaunchSwap text={placeLabel(place, t)} className="shrink-0 font-medium" />
      {branch && <LaunchBranch name={branch} />}
      {place.error && <LaunchError error={place.error} />}
    </LaunchRailRow>
  );
}

function LaunchSetupRow({
  setup,
  lane,
  passesBy,
  onRetry,
}: {
  setup: LaunchSetup;
  lane: number;
  passesBy: boolean;
  onRetry?: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const progress = setupProgress(setup, t);
  return (
    <LaunchRailRow
      lane={lane}
      size="step"
      state={setup.state}
      edges={[
        ...(passesBy ? [{ path: throughPath(lane - 1, ROW_PX) }] : []),
        { path: forkPath(lane, ROW_PX, "step"), lit: setup.state === "active", curved: true },
        ...(setup.commands.length > 0 ? [{ path: outPath(lane, ROW_PX, "step") }] : []),
      ]}
      delayMs={200}
    >
      <LaunchSwap text={setupLabel(setup.state, t)} className="shrink-0 font-medium" />
      {progress && <span className="shrink-0 text-muted-foreground tabular-nums">{progress}</span>}
      <LaunchSetupTime setup={setup} />
      {setup.error && <LaunchError error={setup.error} />}
      {setup.state === "error" && onRetry && <LaunchRetryButton onRetry={onRetry} />}
    </LaunchRailRow>
  );
}

/** How long the setup has been running, or how long it took. */
export function LaunchSetupTime({ setup }: { setup: LaunchSetup }): ReactElement | null {
  if (setup.state === "active" && setup.startedAtMs !== null) {
    return <LaunchElapsed sinceMs={setup.startedAtMs} />;
  }
  if (setup.state !== "done" || setup.durationMs === null) return null;
  return (
    <span className="shrink-0 text-muted-foreground tabular-nums">
      {formatTurnDuration(setup.durationMs)}
    </span>
  );
}

export function LaunchRetryButton({ onRetry }: { onRetry: () => void }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <Button
      variant="outline"
      size="sm"
      type="button"
      className="h-5 shrink-0 gap-1 px-2 text-[11px] phone:hit-area"
      onClick={onRetry}
    >
      <RefreshCwIcon className="size-3" />
      {t("conversation.launch.retrySetup", "Retry setup")}
    </Button>
  );
}

/** The light running down the agent's lane, from its working copy to its node: the last row. */
function LaunchComet({
  size,
  lane,
  rowsAbove,
}: {
  size: NodeSize;
  lane: number;
  rowsAbove: number;
}): ReactElement {
  return (
    <li
      aria-hidden
      className="launch-comet"
      style={{
        left: laneX(lane) - 1,
        top: rowsAbove + ROW_PX / 2 + nodeGap(size),
        bottom: ROW_PX / 2 + nodeGap("agent"),
      }}
    />
  );
}
