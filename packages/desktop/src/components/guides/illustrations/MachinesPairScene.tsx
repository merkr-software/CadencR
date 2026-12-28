import type { ReactElement } from "react";
import { AgentGlyph } from "./agent-chat";
import { Laptop } from "./device-parts";
import { Bar, CheckDisc, Step } from "./guide-parts";

const SCREEN = { y: 21, width: 116, height: 84 };
const HERE = 18;
const THERE = 162;
const SIDEBAR = 66;
const LINK_Y = 82;
/** The conversations of the other computer, and when each one comes over. */
const THEIRS = [
  { width: 32, at: 10 },
  { width: 24, at: 12 },
];

const rowY = (row: number): number => 8 + row * 17.5;

function Row({
  row,
  width,
  theirs,
}: {
  row: number;
  width: number;
  theirs?: boolean;
}): ReactElement {
  return (
    <g transform={`translate(0 ${rowY(row)})`}>
      {theirs ? (
        <rect className="guide-picked" x={5} width={SIDEBAR - 10} height={15.5} rx={4} />
      ) : null}
      <AgentGlyph x={9} y={1.2} size={13} />
      <Bar x={26} y={5.8} width={width} />
    </g>
  );
}

/** The pairing code: the same four signs on both screens. */
function Code(): ReactElement {
  return (
    <g transform="translate(71 52)">
      <rect className="guide-card guide-machines-code" width={40} height={18} rx={5} />
      <rect className="guide-bar-primary" x={6} y={6} width={6} height={6} rx={1} />
      <circle className="guide-bar-primary" cx={17} cy={9} r={3} />
      <rect className="guide-bar-primary" x={21.5} y={6} width={6} height={6} rx={1} />
      <circle className="guide-bar-primary" cx={32} cy={9} r={3} />
    </g>
  );
}

function Sidebar(): ReactElement {
  return <path className="guide-line guide-tree" d={`M${SIDEBAR} 1V${SCREEN.height - 1}`} />;
}

/** A code goes from one computer to the other; its conversations then join the first's list. */
export function MachinesPairScene(): ReactElement {
  return (
    <>
      <Laptop x={THERE} {...SCREEN}>
        <Sidebar />
        {THEIRS.map(({ width }, row) => (
          <Row key={row} row={row} width={width} theirs />
        ))}
      </Laptop>
      <Laptop x={HERE} {...SCREEN}>
        <Sidebar />
        <g className="guide-anim guide-machines-ours">
          <Row row={2} width={28} />
          <Row row={3} width={34} />
        </g>
        <rect className="guide-slot" x={71.5} y={52.5} width={39} height={17} rx={5} />
      </Laptop>
      <g className="guide-story">
        <g transform={`translate(${THERE} ${SCREEN.y})`}>
          <Step at={2} scale={0.6}>
            <Code />
          </Step>
        </g>
        <Step at={7}>
          <path className="guide-line guide-line-branch" d={`M135 ${LINK_Y}H161`} />
        </Step>
        <Step at={7} scale={0.4}>
          <CheckDisc x={148} y={LINK_Y} />
        </Step>
        <g transform={`translate(${HERE} ${SCREEN.y})`}>
          <g className="guide-anim guide-machines-sent">
            <Code />
          </g>
          {THEIRS.map(({ width, at }, row) => (
            <Step key={row} at={at} dx={THERE - HERE}>
              <Row row={row} width={width} theirs />
            </Step>
          ))}
        </g>
      </g>
    </>
  );
}
