import type { ReactElement, ReactNode } from "react";
import { AgentIcon } from "@/components/AgentIcon";
import { Bar } from "./guide-parts";

/** The app's own agent glyph: what makes a pane read as an agent at a glance. */
export function AgentGlyph({
  x,
  y,
  size = 15,
}: {
  x: number;
  y: number;
  size?: number;
}): ReactElement {
  return <AgentIcon className="guide-agent" x={x} y={y} width={size} height={size} />;
}

/** The pane of one agent: its glyph and its title. */
export function AgentPane({
  x,
  y,
  width,
  height,
  children,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  children?: ReactNode;
}): ReactElement {
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect className="guide-card" width={width} height={height} rx={6} />
      <AgentGlyph x={6} y={4} />
      <Bar x={25} y={9.5} width={Math.min(width * 0.36, 44)} className="guide-bar-strong" />
      {children}
    </g>
  );
}

/** What the user said: the bubble on the right of a conversation. */
export function UserBubble({
  right,
  y,
  width,
}: {
  right: number;
  y: number;
  width: number;
}): ReactElement {
  return (
    <>
      <rect className="guide-bubble" x={right - width} y={y} width={width} height={14} rx={6} />
      <Bar x={right - width + 8} y={y + 5} width={width - 16} className="guide-bar-primary" />
    </>
  );
}

/** The message box under a conversation, with its send button. */
export function Composer({ y, width }: { y: number; width: number }): ReactElement {
  return (
    <>
      <rect className="guide-composer" x={6} y={y} width={width} height={15} rx={6} />
      <rect className="guide-bar-primary" x={width - 7} y={y + 3} width={9} height={9} rx={3} />
    </>
  );
}

/** A pointer; the scene's class moves it (`guide-pointer-*`). */
export function Pointer({ className }: { className: string }): ReactElement {
  return (
    <g className={`guide-pointer ${className}`}>
      <path className="guide-pointer-shape" d="M0 0V15L4 11.5L7 17L10 15.5L7 10H12Z" />
    </g>
  );
}
