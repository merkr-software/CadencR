import { useMemo, type ReactElement } from "react";
import { GitMergeIcon } from "lucide-react";
import { useGetChangedFiles, type ChangedFile, type GitStatusSnapshot } from "@/api/generated";
import { NumStat } from "@/components/NumStat";
import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorMessage } from "@/lib/api-errors";
import { changeTotals } from "@/lib/home/change-totals";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import type { DiffFileView } from "@/stores/view-request-store";
import { useHomeDetail } from "@/stores/home-details-store";
import {
  selectGitCheckoutReadable,
  selectGitDisplayStatus,
  useGitStatusStore,
} from "@/stores/useGitStatusStore";
import { HOME_INDENT_CLASS, HOME_META_CLASS, HOME_ROW_CLASS } from "./home-row";
import { HomeChangedFiles } from "./HomeChangedFiles";
import { HomeCodePath } from "./HomeCodePath";
import { HomeError, HomeSection, type HomeSectionProps } from "./HomeSection";

/** The diff each view of the section asks for: the same request as the Git tab, so they share its answer. */
function diffParams(featureId: number, view: DiffFileView, targetBranch: string | undefined) {
  return view === "vs-target"
    ? { feature_id: featureId, mode: "branch", target_branch: targetBranch }
    : { feature_id: featureId, mode: "worktree" };
}

/**
 * How much the code moved, where that work stands on its way to the target
 * branch, and which files it touches.
 */
export function HomeChanges({ conversation, navigation }: HomeSectionProps): ReactElement | null {
  const { t } = useUiTranslation();
  const { featureId, active } = conversation;
  const snapshot = useGitStatusStore(selectGitDisplayStatus(featureId));
  const readable = useGitStatusStore(selectGitCheckoutReadable(featureId));
  // The working copy, or the whole branch when there is nothing left to commit.
  const allCommitted = snapshot?.uncommitted_count === 0 && snapshot.ahead_of_target > 0;
  const [vsTarget, toggleView] = useHomeDetail(featureId, "changes-vs-target", allCommitted);
  const view: DiffFileView = vsTarget ? "vs-target" : "uncommitted";
  const params = diffParams(featureId, view, snapshot?.target_branch);
  const query = { enabled: active && readable && snapshot !== undefined };
  const files = useGetChangedFiles(params, { query });
  if (!snapshot) return null;
  const { error } = files;
  return (
    <HomeSection
      id="changes"
      openLabel={t("workspace.home.openGit", "Open the Git tab")}
      onOpen={() => navigation.openGit(view)}
      aside={
        <ScopeSwitch
          view={view}
          targetBranch={snapshot.target_branch}
          onChange={(next) => next !== view && toggleView()}
        />
      }
    >
      {!error && <ChangeFigures view={view} files={files.data} />}
      {error && (
        <HomeError
          message={apiErrorMessage(
            error,
            t("workspace.home.changes.loadFailed", "The changes could not be read"),
          )}
          onRetry={() => void files.refetch()}
        />
      )}
      {!error && files.data && files.data.length > 0 && (
        <HomeChangedFiles
          featureId={featureId}
          files={files.data}
          onOpen={(file) => navigation.openFileDiff(view, file)}
          onOpenAll={() => navigation.openGit(view)}
        />
      )}
      <Conflicts snapshot={snapshot} onOpen={() => navigation.openGit("uncommitted")} />
      <HomeCodePath snapshot={snapshot} view={view} onOpen={navigation.openGit} />
    </HomeSection>
  );
}

/** How much moved: the figures to read from afar, and the share of each. */
function ChangeFigures({
  view,
  files: changed,
}: {
  view: DiffFileView;
  files: readonly ChangedFile[] | undefined;
}): ReactElement {
  const { t } = useUiTranslation();
  const totals = useMemo(() => changed && changeTotals(changed), [changed]);
  if (!totals) return <Skeleton className="my-2 ml-6 h-4 w-36" />;
  const { files, additions, deletions, partial } = totals;
  if (files === 0) {
    return (
      <p className={cn(HOME_INDENT_CLASS, "py-1 text-muted-foreground")}>
        {t("workspace.home.changes.none", "Nothing changed here.")}
      </p>
    );
  }
  return (
    <div className={cn(HOME_INDENT_CLASS, "pb-1.5")}>
      <p className="flex min-h-8 flex-wrap items-baseline justify-between gap-x-3">
        <NumStat
          additions={additions}
          deletions={deletions}
          className="gap-2.5 text-[20px] leading-7 font-semibold tracking-[-0.02em]"
          notice={partial ? t("sidebar.row.partialDiffStats", "Partial") : undefined}
        />
        <span className={HOME_META_CLASS}>
          {view === "uncommitted"
            ? t("workspace.home.changes.filesToCommit", "{{count, number}} files to commit", {
                count: files,
                defaultValue_one: "{{count, number}} file to commit",
              })
            : t("workspace.git.uncommittedFileRow.folderFiles", "{{count, number}} files", {
                count: files,
                defaultValue_one: "{{count, number}} file",
              })}
        </span>
      </p>
      <ChangeBalance additions={additions} deletions={deletions} />
    </div>
  );
}

/** Added against removed lines, as the two parts of one bar. */
function ChangeBalance({
  additions,
  deletions,
}: {
  additions: number;
  deletions: number;
}): ReactElement | null {
  const parts = [
    { lines: additions, color: "bg-[var(--numstat-add-fg)]" },
    { lines: deletions, color: "bg-[var(--numstat-del-fg)]" },
  ].filter(({ lines }) => lines > 0);
  if (parts.length === 0) return null;
  return (
    <span aria-hidden className="flex h-1.5 gap-0.5">
      {parts.map(({ lines, color }) => (
        <span
          key={color}
          className={cn("min-w-1 basis-0 rounded-[2px] transition-[flex-grow] duration-200", color)}
          style={{ flexGrow: lines }}
        />
      ))}
    </span>
  );
}

/** What the figures compare: two words, the one shown on a wash. */
function ScopeSwitch({
  view,
  targetBranch,
  onChange,
}: {
  view: DiffFileView;
  targetBranch: string;
  onChange: (view: DiffFileView) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const options: { value: DiffFileView; label: string; title?: string }[] = [
    { value: "uncommitted", label: t("workspace.home.changes.uncommitted", "Uncommitted") },
    {
      value: "vs-target",
      label: t("workspace.home.changes.wholeBranch", "Whole branch"),
      title: t("workspace.home.changes.versus", "Compared to {{branch}}", { branch: targetBranch }),
    },
  ];
  return (
    <div
      role="group"
      aria-label={t("workspace.home.changes.comparedTo", "Changes to show")}
      className="flex flex-wrap items-center text-[11.5px] leading-4"
    >
      {options.map(({ value, label, title }) => (
        <button
          key={value}
          type="button"
          aria-pressed={value === view}
          title={title}
          onClick={() => onChange(value)}
          className={cn(
            "rounded-md px-2 py-1 font-medium outline-none transition-colors duration-150 focus-visible:ring-1 focus-visible:ring-ring phone:hit-area",
            value === view
              ? "bg-foreground/[0.08] text-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function Conflicts({
  snapshot,
  onOpen,
}: {
  snapshot: GitStatusSnapshot;
  onOpen: () => void;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const count = snapshot.conflict_count ?? 0;
  if (count === 0) return null;
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(HOME_ROW_CLASS, "font-medium text-[var(--acc-red)]")}
    >
      <GitMergeIcon aria-hidden className="size-4 shrink-0" />
      {t("workspace.home.changes.conflicts", "{{count, number}} files in conflict", {
        count,
        defaultValue_one: "{{count, number}} file in conflict",
      })}
    </button>
  );
}
