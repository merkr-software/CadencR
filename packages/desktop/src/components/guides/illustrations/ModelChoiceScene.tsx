import type { ReactElement } from "react";
import { Pointer } from "./agent-chat";
import { Bar, Step } from "./guide-parts";
import { MenuPanel, PromptBox } from "./prompt-parts";

/** From light to large: the disc grows with the model, the bolts say how fast it is. */
const MODELS = [
  { y: 22, r: 3, width: 40, bolts: 3 },
  { y: 45, r: 5.5, width: 56, bolts: 2 },
  { y: 68, r: 8, width: 72, bolts: 1 },
];
const ROW = { x: 18, width: 260, height: 21, rx: 5 };
const CHIP_Y = 107;
/** The thinking gauge; each press fills one more notch. */
const NOTCHES = [8, 12, 16, 20];

function Bolts({ count, y }: { count: number; y: number }): ReactElement {
  return (
    <>
      {Array.from({ length: count }, (_, index) => (
        <path
          key={index}
          className="guide-model-bolt"
          transform={`translate(${262 - index * 13} ${y - 6})`}
          d="M5 0L0 7H3.5L3 12L8 5H4.5Z"
        />
      ))}
    </>
  );
}

/** The model picked in the menu lands in the composer, then thinks longer. */
export function ModelChoiceScene(): ReactElement {
  return (
    <>
      <PromptBox x={14} y={90} width={268} height={34} />
      <rect className="guide-model-chip" x={20} y={96} width={92} height={22} rx={6} />
      <path className="guide-model-chevron" d="M99 105.5l3 3 3-3" />
      <g className="guide-anim guide-model-before">
        <circle className="guide-model-disc" cx={32} cy={CHIP_Y} r={3} />
        <Bar x={46} y={CHIP_Y - 2} width={30} className="guide-bar-strong" />
      </g>
      {NOTCHES.map((height, index) => {
        const box = { x: 124 + index * 10, y: 117 - height, width: 6, height, rx: 3 };
        return (
          <g key={height}>
            <rect className="guide-model-notch" {...box} />
            {index < 3 && (
              <rect
                className={`guide-bar-primary guide-anim guide-model-notch-${index}`}
                {...box}
              />
            )}
          </g>
        );
      })}
      <g className="guide-story">
        <Step at={2} dy={6}>
          <MenuPanel x={14} y={8} width={268} height={74} />
          <rect className="guide-picked guide-anim guide-model-row-before" y={11.5} {...ROW} />
          <rect className="guide-picked guide-anim guide-model-row" y={57.5} {...ROW} />
          {MODELS.map(({ y, r, width, bolts }) => (
            <g key={y}>
              <circle className="guide-model-disc" cx={32} cy={y} r={r} />
              <Bar x={48} y={y - 2} width={width} className="guide-bar-strong" />
              <Bolts count={bolts} y={y} />
            </g>
          ))}
        </Step>
        <circle
          className="guide-model-disc guide-anim guide-model-landing"
          cx={32}
          cy={CHIP_Y}
          r={8}
        />
        <Bar
          x={46}
          y={CHIP_Y - 2}
          width={46}
          className="guide-bar-strong guide-anim guide-model-name"
        />
        <Pointer className="guide-anim guide-model-pointer" />
      </g>
    </>
  );
}
