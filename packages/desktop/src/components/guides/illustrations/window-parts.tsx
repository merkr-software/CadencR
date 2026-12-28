import type { CSSProperties, ReactElement, ReactNode } from "react";
import { GlobeIcon, type LucideIcon } from "lucide-react";
import { UserBubble } from "./agent-chat";
import { Bar } from "./guide-parts";

/** The window both layout scenes split in two halves. */
export const WINDOW = { x: 14, y: 8, width: 268, height: 116 };
export const HALF = WINDOW.width / 2;

/** One of the app's own tab glyphs. */
export function Glyph({
  icon: Icon,
  x,
  y,
  size = 12,
  className = "guide-tools-glyph",
}: {
  icon: LucideIcon;
  x: number;
  y: number;
  size?: number;
  className?: string;
}): ReactElement {
  return <Icon className={className} x={x} y={y} width={size} height={size} />;
}

/** What gives way when the window splits: `before` is its transform until then. */
export function Yield({ before, children }: { before: string; children: ReactNode }): ReactElement {
  return (
    <g
      className="guide-anim guide-tools-yield"
      style={{ "--guide-before": before } as CSSProperties}
    >
      {children}
    </g>
  );
}

const SHIFTED = `translateX(${HALF}px)`;

/** The frame of the window; what slides in from the right is cut at its edge. */
export function SplitWindow({
  children,
  pane,
}: {
  children: ReactNode;
  pane: ReactNode;
}): ReactElement {
  const { x, y, width, height } = WINDOW;
  return (
    <>
      <rect className="guide-card" {...WINDOW} rx={6} />
      {children}
      <svg x={x} y={y} width={width - 0.5} height={height - 0.5}>
        <g className="guide-story">
          <g transform={`translate(${HALF} 0)`}>
            <Yield before={SHIFTED}>{pane}</Yield>
          </g>
        </g>
      </svg>
    </>
  );
}

/** The right half's ground; the line above it is already drawn. */
export function HalfPane({ height }: { height: number }): ReactElement {
  return <path className="guide-card" d={`M${HALF} 0V${height - 6}a6 6 0 0 1-6 6H0V0`} />;
}

/** The left half once split: a conversation as wide as the window until then. */
export function YieldingConversation({
  children,
}: {
  /** The agent's reply, 118 wide from x=8, y=30. */
  children: ReactNode;
}): ReactElement {
  const composer = { y: 73, right: HALF - 8 };
  const middle = composer.right - 28;
  return (
    <>
      <Yield before={SHIFTED}>
        <UserBubble right={HALF - 8} y={8} width={64} />
      </Yield>
      {children}
      <g className="guide-tools-composer" transform={`translate(0 ${composer.y})`}>
        <path d="M18 0H14a6 6 0 0 0-6 6v3a6 6 0 0 0 6 6H18" />
        <Yield before={`scaleX(${(middle + HALF) / middle})`}>
          <path d={`M18 0h${middle}M18 15h${middle}`} />
        </Yield>
        <Yield before={SHIFTED}>
          <path d={`M${composer.right - 10} 0h4a6 6 0 0 1 6 6v3a6 6 0 0 1-6 6h-4`} />
          <rect
            className="guide-tools-send"
            x={composer.right - 12}
            y={3}
            width={9}
            height={9}
            rx={3}
          />
        </Yield>
      </g>
    </>
  );
}

/** A browser's address field. */
export function AddressField({
  x,
  y,
  width,
  children,
}: {
  x: number;
  y: number;
  width: number;
  children: ReactNode;
}): ReactElement {
  return (
    <>
      <rect className="guide-tools-field" x={x} y={y} width={width} height={13} rx={6.5} />
      <Glyph icon={GlobeIcon} x={x + 4} y={y + 2} size={9} />
      <g transform={`translate(${x + 17} ${y + 4.5})`}>{children}</g>
    </>
  );
}

/** The top of a small web site: its mark, its menu. */
export function SiteMenu({ y, width }: { y: number; width: number }): ReactElement {
  return (
    <>
      <rect className="guide-tools-block" x={8} y={y} width={8} height={8} rx={2.5} />
      <Bar x={width - 44} y={y + 2.5} width={14} height={3} />
      <Bar x={width - 24} y={y + 2.5} width={16} height={3} />
    </>
  );
}

/** A card of a web page: a picture over its caption. */
export function SiteCard({
  x,
  y,
  width,
  height,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
}): ReactElement {
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect className="guide-tools-tile" width={width} height={height} rx={4} />
      <rect
        className="guide-tools-block"
        x={4}
        y={4}
        width={width - 8}
        height={height - 14}
        rx={2}
      />
      <Bar x={4} y={height - 7} width={width * 0.55} height={3} />
    </g>
  );
}
