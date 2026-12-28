import type { ReactElement } from "react";
import { AgentPane, Pointer } from "./agent-chat";
import { Bar, StatusMark, Step } from "./guide-parts";
import { Entry, MenuPanel, PromptBox, TypedSymbol } from "./prompt-parts";

/** The menu's rows; the one with the agent glyph brings in the others. */
const ROWS = [
  { y: 20, width: 58 },
  { y: 37, width: 44 },
  { y: 71, width: 50 },
];
const AGENTS_ROW_Y = 54;
/** The agents that come in, each at the end of its link. */
const AGENTS = [
  { y: 8, at: 7, link: "M142 54C166 54 156 25 182 25" },
  { y: 49, at: 8, link: "M142 54C162 54 162 66 182 66" },
  { y: 90, at: 10, link: "M142 54C166 54 156 107 182 107" },
] as const;

/** A row of the `/` menu brings other agents next to the message box. */
export function PromptSkillsScene(): ReactElement {
  return (
    <>
      <PromptBox x={14} y={92} width={130} height={32} />
      <g className="guide-story">
        {AGENTS.map(({ y, at, link }) => (
          <g key={y}>
            <path
              className={`guide-line guide-skill-link guide-anim guide-skill-link-${at}`}
              pathLength={1}
              d={link}
            />
            <Step at={at} dx={-24} scale={0.85}>
              <AgentPane x={182} y={y} width={100} height={34}>
                <StatusMark x={89} y={11.5} state="working" r={4} />
                <Bar x={8} y={24} width={68} className="guide-anim guide-skill-work" />
              </AgentPane>
            </Step>
          </g>
        ))}
        <g className="guide-anim guide-skill-menu">
          <MenuPanel x={14} y={8} width={130} height={76} />
          <rect
            className="guide-skill-row guide-anim"
            x={17}
            y={AGENTS_ROW_Y - 8.5}
            width={124}
            height={17}
            rx={4}
          />
          {ROWS.map(({ y, width }) => (
            <g key={y}>
              <TypedSymbol kind="slash" x={24} y={y - 6} quiet />
              <Bar x={42} y={y - 2} width={width} />
            </g>
          ))}
          <Entry glyph="agent" x={22} y={AGENTS_ROW_Y} width={66} className="guide-bar-strong" />
        </g>
        <g className="guide-anim guide-skill-chip">
          <rect className="guide-chip" x={21} y={98} width={86} height={20} rx={5} />
          <Entry glyph="agent" x={38} y={108} width={42} className="guide-bar-strong" />
        </g>
        <g className="guide-anim guide-skill-typed">
          <TypedSymbol kind="slash" x={25} y={102} />
        </g>
        <Pointer className="guide-anim guide-skill-pointer" />
      </g>
    </>
  );
}
