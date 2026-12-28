import type { ReactElement } from "react";
import { AgentGlyph } from "./agent-chat";

/** Which model speaks: each one keeps its tint through the council guide. */
export type Voice = "a" | "b" | "c";

/** One model among several: the agent glyph in a disc of its tint. */
export function AgentDisc({ voice, r }: { voice: Voice; r: number }): ReactElement {
  const size = r * 1.3;
  return (
    <g className={`guide-voice-${voice}`}>
      <circle className="guide-council-disc" r={r} />
      <AgentGlyph x={-size / 2} y={-size / 2} size={size} />
    </g>
  );
}
