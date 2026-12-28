import type { ReactElement } from "react";
import { ImageIcon } from "lucide-react";
import { AgentPane, Composer, Pointer } from "./agent-chat";
import { Bar, StatusMark, Step } from "./guide-parts";
import { AddressField, Glyph } from "./window-parts";

const PAGE = { x: 14, y: 8, width: 188, height: 116 };
const CHAT = { x: 208, y: 8, width: 74, height: 116 };
const BUTTON = { x: 12, y: 49, width: 60, height: 17 };

/** The words written on the element, in the box that opens under it. */
function CommentBox(): ReactElement {
  return (
    <Step at={5} dy={-6}>
      <path
        className="guide-tools-comment"
        d="M14 77H36L42 71.5L48 77H124a5 5 0 0 1 5 5V105a5 5 0 0 1-5 5H14a5 5 0 0 1-5-5V82a5 5 0 0 1 5-5Z"
      />
      <Bar x={18} y={84} width={98} className="guide-bar-strong guide-grow guide-grow-at-6" />
      <Bar x={18} y={93} width={58} className="guide-bar-strong guide-grow guide-grow-at-8" />
      <rect className="guide-bar-primary" x={103} y={95} width={20} height={10} rx={3} />
    </Step>
  );
}

/** What the agent receives: the element itself, and the words. */
function Received(): ReactElement {
  return (
    <g className="guide-anim guide-tools-sent">
      <rect className="guide-tools-comment" x={8} y={26} width={58} height={31} rx={5} />
      <rect className="guide-tools-plain" x={14} y={32} width={26} height={8} rx={2.5} />
      <rect className="guide-tools-target" x={12} y={30} width={30} height={12} rx={3.5} />
      <Bar x={13} y={47} width={46} className="guide-bar-strong" />
    </g>
  );
}

/** An element of the page is picked and commented; both reach the agent. */
export function BrowserCommentScene(): ReactElement {
  return (
    <>
      <rect className="guide-card" {...PAGE} rx={6} />
      <g transform={`translate(${PAGE.x} ${PAGE.y})`}>
        <AddressField x={8} y={5} width={PAGE.width - 16}>
          <Bar x={0} y={0} width={58} />
        </AddressField>
        <path className="guide-tools-rule" d={`M0 22H${PAGE.width}`} />
        <Bar x={12} y={28} width={92} height={5} className="guide-bar-strong" />
        <Bar x={12} y={37} width={70} />
        <rect className="guide-tools-block" x={122} y={28} width={54} height={38} rx={4} />
        <Glyph icon={ImageIcon} x={141} y={39} size={16} />
        <rect className="guide-tools-plain" {...BUTTON} rx={4} />
        <Bar x={26} y={55.5} width={32} className="guide-bar-strong" />
      </g>
      <AgentPane {...CHAT}>
        <Composer y={95} width={62} />
      </AgentPane>
      <g className="guide-story">
        <g transform={`translate(${PAGE.x} ${PAGE.y})`}>
          <rect
            className="guide-tools-target guide-anim guide-tools-hover"
            x={BUTTON.x - 3}
            y={BUTTON.y - 3}
            width={BUTTON.width + 6}
            height={BUTTON.height + 6}
            rx={6}
          />
          <CommentBox />
        </g>
        <g transform={`translate(${CHAT.x} ${CHAT.y})`}>
          <Received />
          <Step at={12}>
            <StatusMark x={CHAT.width - 11} y={11.5} state="working" r={4} />
          </Step>
          <Bar x={8} y={65} width={56} className="guide-grow guide-grow-at-12" />
          <Bar x={8} y={74} width={42} className="guide-grow guide-tools-write-2" />
        </g>
        <Pointer className="guide-anim guide-tools-pointer-comment" />
      </g>
    </>
  );
}
