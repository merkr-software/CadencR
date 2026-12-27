import { useRef, useState, type ReactElement, type RefObject } from "react";
import { getHunkSeparatorSlotName, type FileDiff, type FileDiffMetadata } from "@pierre/diffs";
import { ChevronsDown, ChevronsUp, UnfoldVertical } from "lucide-react";

import { patchedFile, wholeFile } from "./files";
import type { DiffHunk } from "./patch";

/** How many hidden lines one press shows. */
export const STEP = 20;

/** `up` continues the lines above, `down` the lines below. */
type Direction = "up" | "down" | "both";

export interface HiddenLines {
  file: FileDiffMetadata;
  /** The library's view of this file, while it is drawn. */
  view: RefObject<FileDiff<number> | null>;
  /** Lines hidden before the hunk of an index, or after the last; `null` before the file is read. */
  count: (index: number) => number | null;
  open: (index: number, direction: Direction) => void;
  reading: boolean;
  problem: { index: number; text: string } | null;
}

/** The lines the patch leaves out: the file is read the first time someone wants some. */
export function useHiddenLines(
  path: string,
  patch: string,
  readFile: (() => Promise<string | null>) | undefined,
): HiddenLines {
  const [file, setFile] = useState(() => patchedFile(path, patch));
  const [opened, setOpened] = useState<Record<number, number>>({});
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState<HiddenLines["problem"]>(null);
  const view = useRef<FileDiff<number> | null>(null);

  const complete = async (): Promise<void> => {
    if (!file.isPartial) return;
    const text = (await readFile?.()) ?? null;
    const whole = text === null ? null : wholeFile(path, patch, text);
    if (!whole) throw new Error("The rest of this file cannot be shown.");
    setFile(whole);
  };
  const open = (index: number, direction: Direction): void => {
    setReading(true);
    setProblem(null);
    complete()
      .then(() => {
        const more = direction === "both" ? Infinity : STEP;
        view.current?.expandHunk(index, direction, more);
        setOpened((before) => ({ ...before, [index]: (before[index] ?? 0) + more }));
      })
      .catch((error: unknown) =>
        setProblem({ index, text: error instanceof Error ? error.message : String(error) }),
      )
      .finally(() => setReading(false));
  };
  const count = (index: number): number | null => {
    const size = file.hunks[index]?.collapsedBefore ?? linesAfter(file);
    return size === null ? null : Math.max(0, size - (opened[index] ?? 0));
  };
  return { file, view, count, open, reading, problem };
}

function linesAfter({ hunks, isPartial, additionLines }: FileDiffMetadata): number | null {
  const last = hunks.at(-1);
  if (isPartial || !last) return null;
  return additionLines.length - last.additionLineIndex - last.additionCount;
}

/** The rows between hunks, each in the place the library keeps for it. */
export function Separators({
  hunks,
  hidden,
  split,
  canOpen,
}: {
  hunks: DiffHunk[];
  hidden: HiddenLines;
  split: boolean;
  canOpen: boolean;
}): ReactElement {
  return (
    <>
      {[...hunks, null].map((hunk, index) =>
        hidden.count(index) ? (
          <div
            key={index}
            slot={getHunkSeparatorSlotName(split ? "deletions" : "unified", index)}
            className="absolute inset-y-0 left-0 flex w-max max-w-[100cqi] items-center gap-1 pl-2 font-sans text-xs text-muted-foreground"
          >
            {canOpen && (
              <Openers
                hidden={hidden}
                index={index}
                count={hidden.count(index) ?? 0}
                last={hunk === null}
              />
            )}
            <span className="truncate px-2">
              {hidden.problem?.index === index ? (
                <span role="alert">{hidden.problem.text}</span>
              ) : (
                hunk?.heading
              )}
            </span>
          </div>
        ) : null,
      )}
    </>
  );
}

function Openers({
  hidden,
  index,
  count,
  last,
}: {
  hidden: HiddenLines;
  index: number;
  count: number;
  last: boolean;
}): ReactElement {
  if (count <= STEP * 2)
    return (
      <Opener
        icon={UnfoldVertical}
        label={`Show ${count} hidden lines`}
        busy={hidden.reading}
        onClick={() => hidden.open(index, "both")}
      />
    );
  return (
    <>
      {index > 0 && (
        <Opener
          icon={ChevronsDown}
          label={`Show ${STEP} more lines below`}
          busy={hidden.reading}
          onClick={() => hidden.open(index, "up")}
        />
      )}
      {!last && (
        <Opener
          icon={ChevronsUp}
          label={`Show ${STEP} more lines above`}
          busy={hidden.reading}
          onClick={() => hidden.open(index, "down")}
        />
      )}
    </>
  );
}

function Opener({
  icon: Icon,
  label,
  busy,
  onClick,
}: {
  icon: typeof ChevronsUp;
  label: string;
  busy: boolean;
  onClick: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={busy}
      onClick={onClick}
      className="inline-flex h-6 w-9 shrink-0 cursor-pointer items-center justify-center rounded outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 disabled:motion-safe:animate-pulse"
    >
      <Icon aria-hidden className="size-3.5" />
    </button>
  );
}

/** What follows the last change: how much is not known before the file is read. */
export function Rest({ hidden, index }: { hidden: HiddenLines; index: number }): ReactElement {
  return (
    <button
      type="button"
      disabled={hidden.reading}
      onClick={() => hidden.open(index, "up")}
      className="flex h-7 w-full cursor-pointer items-center gap-2 bg-surface-sunken px-4 text-left font-sans text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:motion-safe:animate-pulse"
    >
      <ChevronsDown aria-hidden className="size-3.5" />
      {hidden.problem?.index === index ? (
        <span role="alert">{hidden.problem.text}</span>
      ) : (
        "Show what follows"
      )}
    </button>
  );
}
