import { memo, type ReactElement } from "react";
import { Bot, Check, MessageSquare, PenLine } from "lucide-react";
import type { PluginPullFile } from "@cadencr/tab-sdk/api";
import { cn } from "@cadencr/tab-kit";

import { count, splitPath } from "@/lib/text";
import { NO_NOTES, type FileNotes } from "./anchors";
import { foldersOf } from "./stops";

/** The files, by folder, with what is left to read in each. */
export const FileRail = memo(function FileRail({
  files,
  notes,
  viewed,
  current,
  onGo,
}: {
  files: PluginPullFile[];
  notes: Map<string, FileNotes>;
  viewed: (file: PluginPullFile) => boolean;
  current: string | null;
  onGo: (path: string) => void;
}): ReactElement {
  return (
    <nav aria-label="Files changed" className="flex flex-col gap-3 py-3">
      {[...foldersOf(files)].map(([folder, inside]) => (
        <div key={folder} className="flex flex-col">
          {folder && (
            <p
              className="truncate pr-3 pb-1 pl-8 text-left text-[11px] text-muted-foreground [direction:rtl]"
              title={folder}
            >
              {/* The end of a long folder tells more than its start. */}
              <bdi>{folder.slice(0, -1)}</bdi>
            </p>
          )}
          {inside.map((file) => (
            <RailFile
              key={file.path}
              file={file}
              notes={notes.get(file.path) ?? NO_NOTES}
              viewed={viewed(file)}
              current={file.path === current}
              onGo={onGo}
            />
          ))}
        </div>
      ))}
    </nav>
  );
});

function RailFile({
  file,
  notes,
  viewed,
  current,
  onGo,
}: {
  file: PluginPullFile;
  notes: FileNotes;
  viewed: boolean;
  current: boolean;
  onGo: (path: string) => void;
}): ReactElement {
  const unsettled = notes.threads.filter((thread) => !thread.resolved).length;
  return (
    <button
      type="button"
      title={file.path}
      aria-current={current || undefined}
      onClick={() => onGo(file.path)}
      className={cn(
        "mx-1.5 flex h-7 items-center gap-1.5 rounded-md px-1.5 text-left text-[13px] outline-none",
        "transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
        current ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
        viewed && !current && "text-muted-foreground",
      )}
    >
      <Check
        aria-label={viewed ? "Viewed" : undefined}
        aria-hidden={!viewed}
        className={cn("size-3.5 shrink-0 text-acc-green", !viewed && "opacity-0")}
      />
      <span className={cn("min-w-0 flex-1 truncate", file.status === "removed" && "line-through")}>
        {splitPath(file.path).name}
      </span>
      <Mark icon={Bot} total={notes.findings.length} name="finding" className="text-primary" />
      <Mark icon={PenLine} total={notes.drafts.length} name="comment of yours" />
      <Mark icon={MessageSquare} total={unsettled} name="open thread" />
    </button>
  );
}

function Mark({
  icon: Icon,
  total,
  name,
  className,
}: {
  icon: typeof Bot;
  total: number;
  name: string;
  className?: string;
}): ReactElement | null {
  if (total === 0) return null;
  return (
    <span
      title={count(total, name)}
      className={cn(
        "inline-flex shrink-0 items-center gap-0.5 text-[11px] text-muted-foreground tabular-nums",
        className,
      )}
    >
      <Icon aria-hidden className="size-3" />
      {total}
    </span>
  );
}
