import { memo, useEffect, useRef, useState, type ReactElement, type RefObject } from "react";
import { ChevronRight, ExternalLink } from "lucide-react";
import type { PluginPullFile, PluginPullFileStatus } from "@cadencr/tab-sdk/api";
import { Button, Checkbox, cn } from "@cadencr/tab-kit";

import { count, splitPath } from "@/lib/text";
import { useOpenLink } from "@/lib/useAct";
import type { FileNotes } from "@/review/anchors";
import { LooseNotes } from "@/review/StrayNotes";
import { DiffSize } from "@/ui/marks";
import { FileBody } from "./FileBody";

/** More changed lines than this wait to be asked for. */
const LARGE = 1_200;
const LINE_HEIGHT = 20;

const STATUSES: Record<PluginPullFileStatus, string | null> = {
  added: "New",
  removed: "Deleted",
  renamed: "Renamed",
  modified: null,
};

export interface FileCardProps {
  file: PluginPullFile;
  /** Everything the pull request changes in it, once that was read. */
  whole: PluginPullFile | null;
  notes: FileNotes;
  viewed: boolean;
  onViewed: (file: PluginPullFile, viewed: boolean) => void;
  split: boolean;
  partial: boolean;
  /** Where GitHub shows this pull request's files. */
  url: string;
  /** Draw it now: something in it is being gone to. */
  wanted: boolean;
}

export const FileCard = memo(function FileCard(props: FileCardProps): ReactElement {
  const { file, notes, viewed, onViewed, wanted } = props;
  const { path, previous_path, status, additions, deletions } = file;
  const [shut, setShut] = useState<boolean | null>(null);
  const [large, setLarge] = useState(false);
  const { ref, near } = useNear(wanted);
  useEffect(() => {
    if (!wanted) return;
    setShut(false);
    setLarge(true);
  }, [wanted]);
  const { folder, name } = splitPath(path);
  const closed = wanted ? false : (shut ?? viewed);
  const size = additions + deletions;
  const heavy = size > LARGE && !large && !wanted;
  const change = STATUSES[status];
  return (
    <section
      ref={ref}
      data-file={path}
      aria-label={path}
      className="rounded-lg border border-border bg-background"
    >
      <header
        className={cn(
          "sticky top-0 z-10 flex h-10 items-center gap-2 rounded-t-lg bg-card pr-3 pl-1.5",
          closed ? "rounded-b-lg" : "border-b border-border",
        )}
      >
        <Button
          size="icon-xs"
          variant="ghost"
          aria-expanded={!closed}
          aria-label={closed ? "Show this file" : "Hide this file"}
          onClick={() => setShut(!closed)}
        >
          <ChevronRight
            aria-hidden
            className={cn("transition-transform duration-150", !closed && "rotate-90")}
          />
        </Button>
        <h3
          className="min-w-0 truncate text-[13px]"
          title={previous_path ? `${previous_path} → ${path}` : path}
        >
          <span className="text-muted-foreground">{folder}</span>
          <span className="font-medium">{name}</span>
        </h3>
        {change && (
          <span className="shrink-0 rounded-full border border-border px-2 text-[11px] leading-[18px] text-muted-foreground">
            {change}
          </span>
        )}
        <DiffSize additions={additions} deletions={deletions} className="ml-auto" />
        <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground select-none hover:text-foreground">
          <Checkbox
            checked={viewed}
            onCheckedChange={(checked) => {
              setShut(null);
              onViewed(file, checked === true);
            }}
          />
          Viewed
        </label>
      </header>
      {!closed && (
        <div className="overflow-hidden rounded-b-lg">
          {file.patch == null ? (
            <>
              <NoPatch file={file} url={props.url} />
              {hasNotes(notes) && (
                <div className="flex flex-col gap-3 border-t border-border bg-surface-sunken p-3">
                  <LooseNotes notes={notes} />
                </div>
              )}
            </>
          ) : heavy ? (
            <Aside text={`A large change, ${count(size, "line")}.`}>
              <Button size="xs" variant="outline" onClick={() => setLarge(true)}>
                Show it
              </Button>
            </Aside>
          ) : near ? (
            <FileBody
              file={file}
              whole={props.whole}
              notes={notes}
              // Beside an empty column, a whole new file would only be narrower.
              split={props.split && status !== "added" && status !== "removed"}
              partial={props.partial}
            />
          ) : (
            // About as tall as what replaces it, so the scroll bar tells the truth.
            <div style={{ height: file.patch.split("\n").length * LINE_HEIGHT }} />
          )}
        </div>
      )}
    </section>
  );
});

const hasNotes = ({ findings, threads, drafts }: FileNotes): boolean =>
  findings.length + threads.length + drafts.length > 0;

function NoPatch({ file, url }: { file: PluginPullFile; url: string }): ReactElement {
  const open = useOpenLink();
  if (file.status === "renamed" && file.additions + file.deletions === 0)
    return <Aside text={`Renamed from ${file.previous_path ?? "another name"}, not changed.`} />;
  return (
    <Aside text="GitHub gives no diff for this file: it is binary, or too large.">
      <Button size="xs" variant="outline" onClick={() => open(`${url}/files`)}>
        <ExternalLink aria-hidden />
        See it in GitHub
      </Button>
    </Aside>
  );
}

function Aside({ text, children }: { text: string; children?: ReactElement }): ReactElement {
  return (
    <div className="flex items-center gap-3 px-4 py-5 text-xs text-muted-foreground">
      {text}
      {children}
    </div>
  );
}

/** A file is drawn when it comes near the screen, then stays. */
function useNear(wanted: boolean): {
  ref: RefObject<HTMLElement | null>;
  near: boolean;
} {
  const ref = useRef<HTMLElement>(null);
  const [near, setNear] = useState(false);
  const watching = !near && !wanted;
  useEffect(() => {
    const element = ref.current;
    if (!element || !watching) {
      if (wanted) setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => entries.some((entry) => entry.isIntersecting) && setNear(true),
      { root: element.closest("[data-scroller]"), rootMargin: "1200px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [wanted, watching]);
  return { ref, near: near || wanted };
}
