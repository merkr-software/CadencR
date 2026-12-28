import type { ReactElement } from "react";
import { Bar } from "./guide-parts";
import { Entry, MenuPanel, PromptBox, TypedSymbol } from "./prompt-parts";

type Kind = "file" | "agent";

/** The two mentions: where each is typed and what its menu offers. */
const MENTIONS: { kind: Kind; x: number; y: number; symbols: number; width: number }[] = [
  { kind: "file", x: 90, y: 28, symbols: 1, width: 96 },
  { kind: "agent", x: 66, y: 58, symbols: 2, width: 116 },
];
const NAMES = [48, 62, 40];
const ROW_HEIGHT = 14;

/** The list under what is typed; the second row gets picked. */
function MentionMenu({ kind, x, y }: { kind: Kind; x: number; y: number }): ReactElement {
  return (
    <g className={`guide-anim guide-mention-menu-${kind}`}>
      <MenuPanel x={x} y={y} width={120} height={NAMES.length * ROW_HEIGHT + 6} />
      <rect
        className={`guide-picked guide-anim guide-mention-row-${kind}`}
        x={x + 3}
        y={y + 3 + ROW_HEIGHT}
        width={114}
        height={ROW_HEIGHT}
        rx={4}
      />
      {NAMES.map((width, index) => (
        <Entry
          key={width}
          glyph={kind}
          x={x + 8}
          y={y + 3 + ROW_HEIGHT * (index + 0.5)}
          width={width}
        />
      ))}
    </g>
  );
}

/** One `@` brings a file into the message, two bring another conversation. */
export function PromptMentionsScene(): ReactElement {
  return (
    <>
      <PromptBox x={14} y={8} width={268} height={116} />
      <g className="guide-story">
        <Bar x={28} y={25.5} width={54} height={5} className="guide-anim guide-mention-type-0" />
        <Bar x={194} y={25.5} width={64} height={5} className="guide-grow guide-grow-at-6" />
        <Bar x={28} y={55.5} width={30} height={5} className="guide-anim guide-mention-type-2" />
        <Bar x={190} y={55.5} width={52} height={5} className="guide-grow guide-grow-at-12" />
        <Bar x={28} y={85.5} width={128} height={5} className="guide-anim guide-mention-type-4" />
        {MENTIONS.map(({ kind, x, y, symbols, width }) => (
          <g key={kind}>
            <g className={`guide-anim guide-mention-chip-${kind}`}>
              <rect
                className={`guide-mention-${kind}`}
                x={x}
                y={y - 11}
                width={width}
                height={22}
                rx={5}
              />
              <Entry
                glyph={kind}
                x={x + 7 + symbols * 15}
                y={y}
                width={width - symbols * 15 - 34}
                className="guide-bar-strong"
              />
            </g>
            {Array.from({ length: symbols }, (_, index) => (
              <g key={index} className={`guide-anim guide-mention-${kind}-at-${index}`}>
                <TypedSymbol kind="at" x={x + 6 + index * 15} y={y - 6} />
              </g>
            ))}
          </g>
        ))}
        <MentionMenu kind="file" x={90} y={43} />
        <MentionMenu kind="agent" x={66} y={73} />
      </g>
    </>
  );
}
