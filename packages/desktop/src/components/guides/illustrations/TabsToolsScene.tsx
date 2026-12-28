import type { ReactElement } from "react";
import { CodeIcon, GitCompareArrowsIcon, GlobeIcon, TerminalIcon } from "lucide-react";
import { AgentGlyph, Pointer } from "./agent-chat";
import { Bar } from "./guide-parts";
import {
  Glyph,
  HALF,
  HalfPane,
  SplitWindow,
  WINDOW,
  Yield,
  YieldingConversation,
} from "./window-parts";

const STRIP = 24;
/** Where the terminal's tab is, and how far the next ones are. */
const TAB = { x: 60, width: 24 };

const PROMPT = "l3 3-3 3";

/** The terminal, once in its own half, under its own tab. */
function TerminalPane(): ReactElement {
  return (
    <>
      <HalfPane height={WINDOW.height} />
      <path className="guide-tools-rule" d={`M0 ${STRIP}H${HALF}`} />
      <Glyph icon={TerminalIcon} x={10} y={6} className="guide-tools-glyph-on" />
      <Bar x={26} y={10} width={26} className="guide-bar-strong" />
      <rect className="guide-bar-primary" x={6} y={STRIP - 2} width={50} height={2.5} rx={1} />
      <path className="guide-tools-prompt" d={`M10 34${PROMPT}`} />
      <Bar x={20} y={35} width={58} className="guide-bar-strong" />
      <Bar x={10} y={48} width={98} />
      <Bar x={10} y={57} width={76} />
      <rect className="guide-added" x={10} y={66} width={46} height={4} rx={2} />
      <path className="guide-tools-prompt" d={`M10 80${PROMPT}`} />
      <rect className="guide-tools-caret" x={20} y={78} width={5} height={10} rx={1} />
    </>
  );
}

/** The conversation's tabs; the terminal's leaves and the next ones close up. */
function Tabs(): ReactElement {
  return (
    <>
      <path className="guide-tools-rule" d={`M0 ${STRIP}H${WINDOW.width}`} />
      <AgentGlyph x={8} y={4.5} />
      <Bar x={27} y={10} width={24} className="guide-bar-strong" />
      <rect className="guide-bar-primary" x={5} y={STRIP - 2} width={50} height={2.5} rx={1} />
      <g className="guide-story">
        <g className="guide-anim guide-tools-tab">
          <Glyph icon={TerminalIcon} x={TAB.x + 6} y={6} />
        </g>
        <Yield before={`translateX(${TAB.width}px)`}>
          {[GitCompareArrowsIcon, GlobeIcon, CodeIcon].map((icon, index) => (
            <Glyph key={index} icon={icon} x={TAB.x + 6 + index * TAB.width} y={6} />
          ))}
        </Yield>
      </g>
    </>
  );
}

/** The terminal's tab, dragged to the right edge, gets half of the window. */
export function TabsToolsScene(): ReactElement {
  return (
    <>
      <SplitWindow pane={<TerminalPane />}>
        <g transform={`translate(${WINDOW.x} ${WINDOW.y})`}>
          <Tabs />
          <g className="guide-story" transform={`translate(0 ${STRIP})`}>
            <YieldingConversation>
              {[118, 96, 108, 70].map((width, index) => (
                <Yield key={width} before="scaleX(1.9)">
                  <Bar x={8} y={31 + index * 9} width={width} />
                </Yield>
              ))}
            </YieldingConversation>
          </g>
        </g>
      </SplitWindow>
      <g className="guide-story">
        <rect
          className="guide-anim guide-tools-drop"
          x={WINDOW.x + WINDOW.width - 84}
          y={WINDOW.y + STRIP}
          width={84}
          height={WINDOW.height - STRIP}
          rx={5}
        />
        <g className="guide-anim guide-tools-dragged">
          <rect className="guide-tools-chip" width={54} height={20} rx={5} />
          <Glyph icon={TerminalIcon} x={7} y={4} className="guide-tools-glyph-on" />
          <Bar x={24} y={8} width={22} className="guide-bar-strong" />
        </g>
        <Pointer className="guide-anim guide-tools-pointer-drag" />
      </g>
    </>
  );
}
