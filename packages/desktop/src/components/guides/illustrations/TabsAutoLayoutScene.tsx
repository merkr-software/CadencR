import type { ReactElement } from "react";
import { GlobeIcon, PanelRightDashedIcon } from "lucide-react";
import { AgentGlyph, Pointer } from "./agent-chat";
import { Bar, StatusMark, Step } from "./guide-parts";
import {
  AddressField,
  Glyph,
  HALF,
  HalfPane,
  SiteCard,
  SiteMenu,
  SplitWindow,
  WINDOW,
  Yield,
  YieldingConversation,
} from "./window-parts";

const HEADER = 24;
const TOGGLE = { x: WINDOW.width - 32, y: 3.5, width: 26, height: 17, rx: 5 };

/** The page the agent opened, in the half the conversation left. */
function OpenedPage(): ReactElement {
  return (
    <g transform={`translate(0 ${HEADER})`}>
      <HalfPane height={WINDOW.height - HEADER} />
      <AddressField x={8} y={6} width={HALF - 16}>
        <Bar x={0} y={0} width={52} />
      </AddressField>
      <path className="guide-tools-rule" d={`M0 25H${HALF}`} />
      <SiteMenu y={31} width={HALF} />
      <Bar x={8} y={46} width={72} height={5} className="guide-bar-strong" />
      <SiteCard x={8} y={57} width={56} height={28} />
      <SiteCard x={70} y={57} width={56} height={28} />
    </g>
  );
}

/** With auto layout on, the page an agent opens takes its place beside it. */
export function TabsAutoLayoutScene(): ReactElement {
  return (
    <>
      <SplitWindow pane={<OpenedPage />}>
        <g transform={`translate(${WINDOW.x} ${WINDOW.y})`}>
          <g className="guide-story" transform={`translate(0 ${HEADER})`}>
            <YieldingConversation>
              <Yield before="scaleX(1.9)">
                <Bar x={8} y={31} width={112} className="guide-grow guide-tools-write-1" />
              </Yield>
              <Step at={6}>
                <rect className="guide-tools-tile" x={8} y={40} width={62} height={14} rx={4} />
                <Glyph icon={GlobeIcon} x={13} y={42} size={10} className="guide-tools-glyph-on" />
                <Bar x={28} y={45} width={34} className="guide-bar-strong" />
              </Step>
              <Bar x={8} y={60} width={104} className="guide-grow guide-grow-at-12" />
            </YieldingConversation>
          </g>
        </g>
      </SplitWindow>
      <g transform={`translate(${WINDOW.x} ${WINDOW.y})`}>
        <path className="guide-tools-rule" d={`M0 ${HEADER}H${WINDOW.width}`} />
        <AgentGlyph x={8} y={4.5} />
        <Bar x={28} y={10} width={48} className="guide-bar-strong" />
        <StatusMark x={90} y={12} state="working" r={4} />
        <Glyph icon={PanelRightDashedIcon} x={TOGGLE.x + 6} y={5} size={14} />
        <g className="guide-story">
          <Step at={2}>
            <rect className="guide-tools-toggle-back" {...TOGGLE} />
            <rect className="guide-tools-toggle" {...TOGGLE} />
            <Glyph
              icon={PanelRightDashedIcon}
              x={TOGGLE.x + 6}
              y={5}
              size={14}
              className="guide-tools-glyph-on"
            />
          </Step>
        </g>
      </g>
      <Pointer className="guide-anim guide-tools-pointer-toggle" />
    </>
  );
}
