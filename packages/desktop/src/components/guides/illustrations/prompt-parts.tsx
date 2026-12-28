import type { ReactElement, ReactNode } from "react";
import { AgentGlyph } from "./agent-chat";
import { Bar, FileGlyph } from "./guide-parts";

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The message box itself, large, with its send button in the corner. */
export function PromptBox({ children, ...box }: Box & { children?: ReactNode }): ReactElement {
  return (
    <>
      <rect className="guide-card guide-prompt-box" {...box} rx={8} />
      <g transform={`translate(${box.x + box.width - 22} ${box.y + box.height - 22})`}>
        <rect className="guide-bar-primary" width={14} height={14} rx={4} />
        <path className="guide-check" d="M7 10.5V4M4.2 6.6L7 3.8L9.8 6.6" />
      </g>
      {children}
    </>
  );
}

/** The panel a typed symbol or a control opens. */
export function MenuPanel(box: Box): ReactElement {
  return <rect className="guide-card guide-prompt-menu" {...box} rx={6} />;
}

export type SymbolKind = "at" | "slash";

const SYMBOLS: Record<SymbolKind, string> = {
  at: "M8.7 6a2.7 2.7 0 1 1-5.4 0a2.7 2.7 0 1 1 5.4 0M8.7 3.4V7a1.8 1.8 0 0 0 3.5 0V6A6.2 6.2 0 1 0 9.7 11",
  slash: "M2 12L7 0",
};

/** A symbol as it is typed; 12px high, its top left at `x`, `y`. */
export function TypedSymbol({
  kind,
  x,
  y,
  quiet = false,
}: {
  kind: SymbolKind;
  x: number;
  y: number;
  quiet?: boolean;
}): ReactElement {
  return (
    <path
      className={quiet ? "guide-symbol guide-symbol-quiet" : "guide-symbol"}
      transform={`translate(${x} ${y})`}
      d={SYMBOLS[kind]}
    />
  );
}

/** What a menu lists or a chip holds: its glyph, then its name. */
export function Entry({
  glyph,
  x,
  y,
  width,
  className,
}: {
  glyph: "file" | "agent";
  x: number;
  /** Middle of the line. */
  y: number;
  width: number;
  className?: string;
}): ReactElement {
  return (
    <>
      {glyph === "file" ? (
        <FileGlyph x={x + 2} y={y - 6} />
      ) : (
        <AgentGlyph x={x} y={y - 7} size={14} />
      )}
      <Bar x={x + 19} y={y - 2} width={width} className={className} />
    </>
  );
}
