import type { ReactElement } from "react";
import { RotateCwIcon } from "lucide-react";
import { AgentPane, Composer, UserBubble } from "./agent-chat";
import { Bar, StatusMark, Step } from "./guide-parts";
import { AddressField, Glyph, SiteCard, SiteMenu } from "./window-parts";

const CHAT = { x: 14, y: 8, width: 100, height: 116 };
const BROWSER = { x: 120, y: 8, width: 162, height: 116 };
const CENTER = BROWSER.width / 2;
const CARD = { y: 82, width: 44, height: 27 };

function centered(width: number): { x: number; width: number } {
  return { x: CENTER - width / 2, width };
}

/** The page: what the agent changes comes last, over what was there. */
function Page(): ReactElement {
  return (
    <>
      <SiteMenu y={31} width={BROWSER.width} />
      <Bar {...centered(84)} y={45} height={5} className="guide-bar-strong" />
      <Bar {...centered(60)} y={54} />
      <rect className="guide-tools-plain" {...centered(34)} y={64} height={10} rx={3} />
      <SiteCard x={8} {...CARD} />
      <SiteCard x={59} {...CARD} />
      <Step at={10} scale={0.6}>
        <rect className="guide-bar-primary" {...centered(56)} y={62} height={14} rx={4} />
        <Bar {...centered(28)} y={67} className="guide-bar-on-primary" />
      </Step>
      <Step at={12} dy={8}>
        <SiteCard x={110} {...CARD} />
      </Step>
    </>
  );
}

/** An address is typed, the app shows, and the page follows what the agent writes. */
export function BrowserAppScene(): ReactElement {
  return (
    <>
      <AgentPane {...CHAT}>
        <g className="guide-story">
          <Step at={5}>
            <StatusMark x={CHAT.width - 11} y={11.5} state="working" r={4} />
          </Step>
          <Step at={5} dy={10}>
            <UserBubble right={92} y={26} width={62} />
          </Step>
          <Bar x={8} y={49} width={80} className="guide-grow guide-grow-at-7" />
          <Bar x={8} y={58} width={62} className="guide-grow guide-grow-at-8" />
          <Bar x={8} y={67} width={74} className="guide-grow guide-grow-at-11" />
        </g>
        <Composer y={95} width={88} />
      </AgentPane>
      <rect className="guide-card" {...BROWSER} rx={6} />
      <g transform={`translate(${BROWSER.x} ${BROWSER.y})`}>
        <Glyph icon={RotateCwIcon} x={8} y={8} size={9} />
        <path className="guide-tools-rule" d={`M0 25H${BROWSER.width}`} />
        <AddressField x={23} y={6} width={BROWSER.width - 31}>
          <g className="guide-story">
            <Bar x={0} y={0} width={58} className="guide-bar-strong guide-grow guide-tools-type" />
          </g>
        </AddressField>
        <g className="guide-story">
          <Step at={3} dy={6}>
            <Page />
          </Step>
        </g>
      </g>
    </>
  );
}
