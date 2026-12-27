import { useState, type ReactElement } from "react";
import { ChevronDown, ChevronUp, Columns2, Files, Rows3 } from "lucide-react";
import { Button, Popover, PopoverContent, PopoverTrigger, cn } from "@cadencr/tab-kit";

import { usePageShortcut } from "@/lib/shortcuts";
import { count } from "@/lib/text";

export interface FilesBarProps {
  viewed: number;
  total: number;
  /** The list of files, which has no column of its own on a narrow page. */
  rail: ReactElement;
  /** Only when the user reviewed an older commit. */
  since: { on: boolean; onChange: (on: boolean) => void } | null;
  split: boolean;
  onSplit: (split: boolean) => void;
  /** What is left to read, and which one the reader is at. */
  stops: number;
  at: number | null;
  onStep: (by: 1 | -1) => void;
}

export function FilesBar(props: FilesBarProps): ReactElement {
  const { viewed, total, since, split, stops, at } = props;
  const keys = usePageShortcut("side-by-side", () => props.onSplit(!split));
  return (
    <div className="flex h-10 shrink-0 items-center gap-4 border-b border-border px-4 text-xs whitespace-nowrap text-muted-foreground">
      <NarrowRail rail={props.rail} />
      <span className="flex items-center gap-2 tabular-nums">
        <span
          role="progressbar"
          aria-label="Files viewed"
          aria-valuenow={viewed}
          aria-valuemin={0}
          aria-valuemax={total}
          className="hidden h-1 w-20 overflow-hidden @2xl:block rounded-full bg-accent"
        >
          <span
            className="block h-full origin-left rounded-full bg-primary transition-transform duration-200 ease-out"
            style={{ transform: `scaleX(${total ? viewed / total : 0})` }}
          />
        </span>
        {viewed} of {total} viewed
      </span>
      {since && (
        <span role="group" aria-label="Which changes" className="flex rounded-md bg-accent p-0.5">
          <Segment on={!since.on} onClick={() => since.onChange(false)}>
            All changes
          </Segment>
          <Segment on={since.on} onClick={() => since.onChange(true)}>
            Since your review
          </Segment>
        </span>
      )}
      <span className="ml-auto flex items-center gap-1">
        {stops > 0 && (
          <>
            <span className="hidden pr-1 tabular-nums @xl:inline">
              {at === null ? `${count(stops, "remark")} to read` : `Remark ${at + 1} of ${stops}`}
            </span>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Previous remark"
              title="Previous remark (P)"
              onClick={() => props.onStep(-1)}
            >
              <ChevronUp aria-hidden />
            </Button>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Next remark"
              title="Next remark (N)"
              onClick={() => props.onStep(1)}
            >
              <ChevronDown aria-hidden />
            </Button>
          </>
        )}
      </span>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-pressed={split}
        aria-label="Side by side"
        title={`Show the changes ${split ? "in one column" : "side by side"}${keys}`}
        onClick={() => props.onSplit(!split)}
      >
        {split ? <Rows3 aria-hidden /> : <Columns2 aria-hidden />}
      </Button>
    </div>
  );
}

function NarrowRail({ rail }: { rail: ReactElement }): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="xs" variant="ghost" className="-ml-2 text-foreground @4xl:hidden">
          <Files aria-hidden />
          Files
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="max-h-96 w-72 overflow-y-auto p-0"
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest("button")) setOpen(false);
        }}
      >
        {rail}
      </PopoverContent>
    </Popover>
  );
}

function Segment({
  on,
  onClick,
  children,
}: {
  on: boolean;
  onClick: () => void;
  children: string;
}): ReactElement {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "h-6 rounded px-2 font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
        on ? "bg-background text-foreground shadow-xs" : "hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}
