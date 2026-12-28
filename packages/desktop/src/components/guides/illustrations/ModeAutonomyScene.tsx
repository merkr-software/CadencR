import type { ReactElement } from "react";
import { AgentPane, Pointer } from "./agent-chat";
import { Bar, StatusMark, Step } from "./guide-parts";

const PANE = { x: 14, y: 8, width: 268, height: 116 };
/** The agent's steps; the first two stop on a request, the others do not. */
const STEPS = [
  { y: 32, width: 104 },
  { y: 47, width: 82 },
  { y: 62, width: 118 },
  { y: 77, width: 92 },
];
const MARK_X = 17;
const ALLOW = { x: 206, width: 48, height: 11, rx: 4 };

function Done({ y }: { y: number }): ReactElement {
  return (
    <>
      <circle className="guide-mode-done-disc" cx={MARK_X} cy={y} r={5} />
      <path className="guide-check" d={`M${MARK_X - 2.4} ${y + 0.2}l1.7 1.8 3.2-3.8`} />
    </>
  );
}

/** A request that got its answer: it stays in the conversation. */
function Allowed({ y }: { y: number }): ReactElement {
  return (
    <>
      <rect className="guide-mode-allowed" y={y - 5.5} {...ALLOW} />
      <Bar x={ALLOW.x + 12} y={y - 2} width={24} className="guide-bar-primary" />
    </>
  );
}

const PAUSE = "M-21 -5.5h4v11h-4zM-14 -5.5h4v11h-4z";
const GO_ON = "M94 -6l8 6-8 6zM102.5 -6l8 6-8 6z";
const TRACK = { y: -3, width: 84, height: 6, rx: 3 };

/** The composer's mode control: three notches, from pausing to going on alone. */
function ModeSlider(): ReactElement {
  return (
    <g transform="translate(38 101)">
      <path className="guide-mode-end" d={PAUSE} />
      <path className="guide-mode-end-ask guide-anim guide-mode-low" d={PAUSE} />
      <path className="guide-mode-end" d={GO_ON} />
      <path className="guide-bar-primary guide-anim guide-mode-high" d={GO_ON} />
      <rect className="guide-mode-track" {...TRACK} />
      <rect className="guide-bar-primary guide-anim guide-mode-fill" {...TRACK} />
      <circle className="guide-mode-notch" cx={4} r={1.5} />
      <circle className="guide-mode-notch" cx={42} r={1.5} />
      <circle className="guide-mode-knob guide-anim" cx={80} r={7} />
    </g>
  );
}

/** An agent stops to ask at each step; its mode is raised, and it goes on alone. */
export function ModeAutonomyScene(): ReactElement {
  return (
    <>
      <AgentPane {...PANE}>
        <rect className="guide-composer" x={6} y={90} width={256} height={22} rx={6} />
        <rect className="guide-bar-primary" x={245} y={95} width={12} height={12} rx={3.5} />
        {STEPS.map(({ y, width }) => (
          <g key={y}>
            <circle className="guide-checkbox" cx={MARK_X} cy={y} r={4.5} />
            <Bar x={30} y={y - 2} width={width} />
          </g>
        ))}
        <g className="guide-story">
          <ModeSlider />
          <g className="guide-anim guide-mode-asking">
            <rect className="guide-asking-ring" width={PANE.width} height={PANE.height} rx={6} />
            <g className="guide-anim guide-mode-request-place">
              <rect className="guide-mode-request" x={7} y={24} width={254} height={16} rx={5} />
              <circle className="guide-dot-waiting" cx={MARK_X} cy={32} r={5} />
              <Bar x={30} y={30} width={82} className="guide-bar-strong" />
              <rect className="guide-answer-picked" y={26.5} {...ALLOW} />
              <Bar x={ALLOW.x + 12} y={30} width={24} className="guide-bar-on-primary" />
            </g>
          </g>
          <g className="guide-anim guide-mode-running">
            <circle className="guide-asking-back" cx={MARK_X} cy={32} r={6} />
            <StatusMark x={MARK_X} y={32} state="working" r={4} />
          </g>
          <Step at={3}>
            <Done y={32} />
            <Allowed y={32} />
          </Step>
          <Step at={6}>
            <Done y={47} />
            <Allowed y={47} />
          </Step>
          <g className="guide-anim guide-mode-done-3">
            <Done y={62} />
          </g>
          <g className="guide-anim guide-mode-done-4">
            <Done y={77} />
          </g>
        </g>
      </AgentPane>
      <g className="guide-story">
        <Pointer className="guide-anim guide-mode-pointer" />
      </g>
    </>
  );
}
