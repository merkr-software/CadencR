import type { CSSProperties, ReactElement, ReactNode } from "react";
import type { LaunchStepState } from "@/lib/launch/launch-plan";
import {
  COMMAND_ROW_PX,
  laneX,
  NODE_PX,
  railPx,
  ROW_PX,
  textX,
  type NodeSize,
} from "./launch-geometry";

/** `idle` is a place, not a step: it is neither pending nor done. */
export type LaunchNodeState = LaunchStepState | "idle";

export interface LaunchEdge {
  path: string;
  /** Leads to the step under way. */
  lit?: boolean;
  /** Leaves its lane for the next one. */
  curved?: boolean;
}

interface LaunchRailRowProps {
  lane: number;
  size: NodeSize;
  state: LaunchNodeState;
  edges: readonly LaunchEdge[];
  /** When the row's part of the drawing starts, after its mount. */
  delayMs?: number;
  /** Drawn inside the node: the provider's logo. */
  icon?: ReactNode;
  /** The working copy's row: the one that becomes the record. */
  isPlace?: boolean;
  children: ReactNode;
}

/** One step: its part of the lines, its node, then what it says. */
export function LaunchRailRow({
  lane,
  size,
  state,
  edges,
  delayMs = 0,
  icon,
  isPlace,
  children,
}: LaunchRailRowProps): ReactElement {
  const height = size === "command" ? COMMAND_ROW_PX : ROW_PX;
  const width = railPx(lane);
  const node = NODE_PX[size];
  return (
    <li
      className="launch-row"
      data-place={isPlace || undefined}
      style={
        {
          height,
          paddingInlineStart: textX(lane),
          "--launch-delay": `${delayMs}ms`,
        } as CSSProperties
      }
    >
      <svg
        aria-hidden
        className="launch-edges"
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
      >
        {edges.map(({ path, lit, curved }) => (
          // `pathLength` 1 lets one keyframe draw a path of any length.
          <path
            key={path}
            d={path}
            pathLength={1}
            data-lit={lit || undefined}
            data-curved={curved || undefined}
          />
        ))}
      </svg>
      <LaunchNode
        size={size}
        state={state}
        icon={icon}
        style={{ position: "absolute", left: laneX(lane) - node / 2, top: (height - node) / 2 }}
      />
      <div className="launch-text">{children}</div>
    </li>
  );
}

/** A step's node, on its lane or on a line of its own. */
export function LaunchNode({
  size,
  state,
  icon,
  style,
}: {
  size: NodeSize;
  state: LaunchNodeState;
  icon?: ReactNode;
  style?: CSSProperties;
}): ReactElement {
  return (
    <span
      aria-hidden
      className="launch-node"
      data-size={size}
      data-state={state}
      style={{ width: NODE_PX[size], height: NODE_PX[size], ...style }}
    >
      <LaunchNodeMark size={size} state={state} />
      {icon}
    </span>
  );
}

/** What tells a node's state apart by its shape, colors aside. */
function LaunchNodeMark({
  size,
  state,
}: {
  size: NodeSize;
  state: LaunchNodeState;
}): ReactElement | null {
  // The agent is its provider's logo, bare: dimmed until it starts.
  if (size === "agent") return null;
  if (state === "active") return <span className="launch-ring" />;
  if (state === "done" && size === "step") {
    return (
      <svg viewBox="0 0 12 12" className="launch-glyph">
        <path d="M1.6 6.5 4.6 9.4 10.4 2.9" pathLength={1} />
      </svg>
    );
  }
  if (state === "error") {
    return (
      <svg viewBox="0 0 12 12" className="launch-glyph">
        <path d="M2.6 2.6 9.4 9.4" pathLength={1} />
        <path d="M9.4 2.6 2.6 9.4" pathLength={1} />
      </svg>
    );
  }
  return null;
}
