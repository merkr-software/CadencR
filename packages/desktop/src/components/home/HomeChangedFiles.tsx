import { useMemo, type ReactElement } from "react";
import { FileSymlinkIcon } from "lucide-react";
import type { ChangedFile } from "@/api/generated";
import { deriveChangeTypeFromStatus } from "@/components/diff/DiffStatusIcon";
import { useOpenDiffInEditor } from "@/components/diff/OpenDiffInEditorContext";
import { FileSymbolIcon } from "@/components/editor/file-icons";
import { NumStat } from "@/components/NumStat";
import { splitGitPath } from "@/lib/git-display-path";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { useHomeDetail } from "@/stores/home-details-store";
import type { DiffFileView } from "@/stores/view-request-store";
import { HOME_META_CLASS, HOME_ROW_CLASS, HOME_ROW_INDENT_CLASS } from "./home-row";
import { HomeMore } from "./HomeSection";

/** Rows before the rest folds. */
const FOLDED_ROWS = 5;
/** Rows at most: past that, the Git tab is where to read them. */
const MAX_ROWS = 60;

function changedLines({ additions, deletions }: ChangedFile): number {
  return additions + deletions;
}

/** The files behind the figures, the most changed first; each opens its own diff. */
export function HomeChangedFiles({
  featureId,
  view,
  files,
  onOpen,
  onOpenAll,
}: {
  featureId: number;
  /** The diff they come from: each remembers how far its own list is unfolded. */
  view: DiffFileView;
  files: readonly ChangedFile[];
  onOpen: (file: string) => void;
  onOpenAll: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const [all, toggleAll] = useHomeDetail(featureId, `changed-files-${view}`);
  const sorted = useMemo(
    () =>
      files.toSorted((a, b) => changedLines(b) - changedLines(a) || a.file.localeCompare(b.file)),
    [files],
  );
  const reachable = Math.min(sorted.length, MAX_ROWS);
  const shown = sorted.slice(0, all ? reachable : FOLDED_ROWS);
  return (
    <>
      <ul>
        {shown.map((file) => (
          <FileRow key={file.file} file={file} onOpen={() => onOpen(file.file)} />
        ))}
      </ul>
      <HomeMore open={all} hidden={reachable - FOLDED_ROWS} onToggle={toggleAll} />
      {all && sorted.length > reachable && (
        <button
          type="button"
          onClick={onOpenAll}
          className={cn(
            HOME_ROW_CLASS,
            HOME_ROW_INDENT_CLASS,
            "text-xs text-muted-foreground hover:text-foreground",
          )}
        >
          {t(
            "workspace.home.changes.restInGit",
            "See the {{count, number}} others in the Git tab",
            {
              count: sorted.length - reachable,
              defaultValue_one: "See the other one in the Git tab",
            },
          )}
        </button>
      )}
    </>
  );
}

/** A file says it is new or gone by the look of its name, as in the editor's tree. */
const NAME_CLASS: Partial<Record<ReturnType<typeof deriveChangeTypeFromStatus>, string>> = {
  new: "text-[var(--numstat-add-fg)]",
  deleted: "text-muted-foreground line-through",
};

function FileRow({ file, onOpen }: { file: ChangedFile; onOpen: () => void }): ReactElement {
  const { t } = useUiTranslation();
  const openInEditor = useOpenDiffInEditor();
  const { name, folder } = splitGitPath(file.file);
  const change = deriveChangeTypeFromStatus(file.status);
  const editable = openInEditor && change !== "deleted" && file.folded_files == null;
  return (
    <li className="group/file relative">
      <button
        type="button"
        title={t("workspace.home.changes.showDiff", "Show the changes of {{file}}", {
          file: file.file,
        })}
        onClick={onOpen}
        className={HOME_ROW_CLASS}
      >
        <FileSymbolIcon
          fileName={file.file}
          className={cn("size-4 shrink-0", change === "deleted" && "opacity-60 grayscale")}
        />
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className={cn("max-w-full shrink-0 truncate", NAME_CLASS[change])}>{name}</span>
          <span className={cn("min-w-0 truncate", HOME_META_CLASS)}>{folder}</span>
        </span>
        {/* The editor button takes this place under the pointer; the phone layout has none. */}
        <span
          className={cn("shrink-0", editable && "desktop:can-hover:group-hover/file:invisible")}
        >
          {file.folded_files != null ? (
            <span className={HOME_META_CLASS}>
              {t("workspace.git.uncommittedFileRow.folderFiles", "{{count, number}} files", {
                count: file.folded_files,
                defaultValue_one: "{{count, number}} file",
              })}
            </span>
          ) : (
            <NumStat
              additions={file.additions}
              deletions={file.deletions}
              className="text-[11.5px]"
            />
          )}
        </span>
      </button>
      {editable && (
        <button
          type="button"
          aria-label={t("workspace.home.changes.openInEditor", "Open {{file}} in the editor", {
            file: file.file,
          })}
          title={t("workspace.home.changes.openInEditorShort", "Open in the editor")}
          onClick={() => openInEditor(file.file)}
          className="absolute top-1/2 -right-1.5 hidden size-6 -translate-y-1/2 place-items-center rounded-md text-muted-foreground opacity-0 outline-none transition-opacity duration-150 group-hover/file:opacity-100 hover:text-foreground focus-visible:bg-popover focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-ring desktop:can-hover:grid"
        >
          <FileSymlinkIcon aria-hidden className="size-3.5" />
        </button>
      )}
    </li>
  );
}
