import { useMemo, type CSSProperties, type ReactElement, type ReactNode } from "react";
import type { DiffLineAnnotation, FileDiffOptions } from "@pierre/diffs";
import { cn } from "@/lib/utils";
import { DIFF_LOOK, PierreDiff } from "@/components/diff/shared/PierreDiff";
import { Rest, Separators, STEP, useHiddenLines } from "./diff/hidden-lines";
import {
  numberOn,
  parsePatch,
  textAt,
  type DiffHunk,
  type DiffRange,
  type DiffSide,
} from "./diff/patch";
import { useDiffTheme } from "./diff/theme";
import { NO_PICKING, selectionOf, usePicking } from "./diff/usePicking";

export { numberOn, parsePatch, sideOf, textAt } from "./diff/patch";
export type { DiffHunk, DiffLine, DiffRange, DiffSide } from "./diff/patch";

/** Something to show under a line. */
export interface DiffNote {
  side: DiffSide;
  line: number;
  children: ReactNode;
}

export interface DiffProps {
  /** Its name says the language. */
  path: string;
  /** The hunks of one file, with or without the lines that name it. */
  patch: string;
  /** Old beside new, instead of one column. */
  split?: boolean;
  /** Long lines wrap, instead of scrolling. */
  wrap?: boolean;
  /** Shown under their line. One about a line the patch leaves out is not shown. */
  notes?: DiffNote[];
  /** Lets the reader pick lines, and hears which. */
  onPick?: (range: DiffRange) => void;
  /** Whether these lines can be picked. All can, by default. */
  canPick?: (range: DiffRange) => boolean;
  /** Lines to show as picked. */
  picked?: DiffRange | null;
  /** Reads the whole new file: the reader can then open the lines the patch leaves out. */
  readFile?: () => Promise<string | null>;
  /** Height, in pixels, of what stays above the lines while the page scrolls. */
  stickyTop?: number;
  className?: string;
}

/** What the shared renderer reads from the desktop, given its value in a tab. */
const VARIABLES = {
  "--font-mono": "var(--cadencr-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)",
  "--code-font-size": "12px",
  "--primary": "var(--cadencr-primary)",
  "--primary-foreground": "var(--cadencr-primary-foreground)",
  "--foreground": "var(--cadencr-foreground)",
} as CSSProperties;

const CSS = `${DIFF_LOOK.unsafeCSS}
  :host { container-type: inline-size; }
  :host([data-closed]) [data-utility-button] { display: none; }
  [data-separator="custom"] {
    position: relative;
    height: 28px;
    background-color: var(--diffs-bg-separator);
  }
  [data-selected-line] { scroll-margin: var(--diff-sticky-top) 0 1rem; }
`;

/**
 * One file's changes, as CadencR's Git tab shows them.
 *
 * The page sets the colors: it needs `preset.css`, `diff.css` and the theme the
 * SDK applies.
 */
export function Diff(props: DiffProps): ReactElement | null {
  const { path, patch } = props;
  const hunks = useMemo(() => parsePatch(patch), [patch]);
  if (hunks.length === 0) return null;
  // Another text is another view: what was picked or opened was about this one.
  return <DiffView key={`${path}\n${patch}`} {...props} hunks={hunks} />;
}

const anyLines = (): boolean => true;
const nothing = (): void => undefined;
const noRow = (): null => null;
const NOWHERE: DiffRange = { side: "new", from: 0, to: 0 };

function DiffView({
  path,
  patch,
  hunks,
  split = false,
  wrap = false,
  notes = [],
  onPick,
  canPick = anyLines,
  picked = null,
  readFile,
  stickyTop = 0,
  className,
}: DiffProps & { hunks: DiffHunk[] }): ReactElement {
  const { theme, themeType } = useDiffTheme();
  const hidden = useHiddenLines(path, patch, readFile);
  const picking = usePicking(hunks, canPick, onPick ?? nothing, stickyTop);
  const canOpen = readFile !== undefined;
  const pickable = onPick !== undefined;
  const hasRows = canOpen || hunks.some(({ heading }) => heading !== "");
  const options = useMemo<FileDiffOptions<number>>(
    () => ({
      ...DIFF_LOOK,
      unsafeCSS: CSS,
      diffStyle: split ? "split" : "unified",
      overflow: wrap ? "wrap" : "scroll",
      theme,
      themeType,
      disableFileHeader: true,
      expansionLineCount: STEP,
      // Drawn by `Separators`, in the place this keeps.
      hunkSeparators: hasRows ? noRow : "simple",
      onPostRender: (node, instance, phase) => {
        DIFF_LOOK.onPostRender(node, instance, phase);
        hidden.view.current = phase === "unmount" ? null : instance;
      },
      ...(pickable ? picking.options : NO_PICKING),
    }),
    [hasRows, hidden.view, pickable, picking.options, split, theme, themeType, wrap],
  );
  const places = useAnnotations(notes, hunks);
  const { side, from, to } = picking.picked ?? picked ?? NOWHERE;
  const selected = useMemo(() => {
    const range = { side, from, to };
    return isDrawn(range, hunks) ? selectionOf(range) : null;
  }, [from, hunks, side, to]);
  const view = (
    <PierreDiff
      patch={patch}
      parsed={hidden.file}
      options={options}
      lineAnnotations={places}
      renderAnnotation={({ metadata }) => notes[metadata]?.children}
      selectedLines={selected}
    >
      {hasRows && <Separators hunks={hunks} hidden={hidden} split={split} canOpen={canOpen} />}
    </PierreDiff>
  );
  const style = { ...VARIABLES, "--diff-sticky-top": `${stickyTop + 8}px` } as CSSProperties;
  return (
    <div className={cn("cadencr-diff", className)} style={style}>
      {pickable ? (
        // The arrows pick lines here: it is a control, as a list box is.
        <div
          className="outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          role="group"
          tabIndex={0}
          aria-label={`Changes in ${path}. Arrows pick lines, C or Enter takes them.`}
          onKeyDown={picking.onKeyDown}
        >
          {view}
        </div>
      ) : (
        view
      )}
      {canOpen && hidden.file.isPartial && !isWhole(hunks) && (
        <Rest hidden={hidden} index={hunks.length} />
      )}
      {pickable && (
        <p className="sr-only" aria-live="polite">
          {picking.picked && picking.byKeyboard ? spoken(picking.picked, hunks) : ""}
        </p>
      )}
    </div>
  );
}

/** A new or a deleted file: there are no other lines. */
const isWhole = (hunks: DiffHunk[]): boolean =>
  (["add", "del"] as const).some((kind) =>
    hunks.every(({ lines }) => lines.every((line) => line.kind === kind)),
  );

const spoken = ({ side, from, to }: DiffRange, hunks: DiffHunk[]): string =>
  `${from === to ? `Line ${from}` : `Lines ${from} to ${to}`}: ${textAt(hunks, side, from, to) ?? ""}`;

const isDrawn = ({ side, from, to }: DiffRange, hunks: DiffHunk[]): boolean =>
  textAt(hunks, side, from, from) !== null && textAt(hunks, side, to, to) !== null;

/** Notes by their index. The library draws again when this changes: only a move counts. */
function useAnnotations(notes: DiffNote[], hunks: DiffHunk[]): DiffLineAnnotation<number>[] {
  const key = notes.map(({ side, line }) => `${side} ${line}`).join();
  return useMemo(
    () =>
      key === ""
        ? []
        : key.split(",").flatMap((place, index) => {
            const [side, number] = place.split(" ");
            const line = Number(number);
            const isOld = side === "old";
            const known = hunks.some((hunk) =>
              hunk.lines.some((one) => numberOn(one, isOld ? "old" : "new") === line),
            );
            return known
              ? [
                  {
                    side: isOld ? ("deletions" as const) : ("additions" as const),
                    lineNumber: line,
                    metadata: index,
                  },
                ]
              : [];
          }),
    [hunks, key],
  );
}
