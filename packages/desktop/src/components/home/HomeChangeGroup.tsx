import { memo, useMemo, type ReactElement } from "react";
import { CircleCheckIcon, CircleDashedIcon } from "lucide-react";
import { useGetChangedFiles } from "@/api/generated";
import { NumStat } from "@/components/NumStat";
import { PR_ICON_STYLE, TONE_TEXT } from "@/components/PrStatusIndicators";
import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorMessage } from "@/lib/api-errors";
import { changeTotals, type ChangeTotals } from "@/lib/home/change-totals";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { useHomeDetail } from "@/stores/home-details-store";
import type { DiffFileView } from "@/stores/view-request-store";
import { HOME_META_CLASS } from "./home-row";
import { HomeChangedFiles } from "./HomeChangedFiles";
import { HomeDisclosure } from "./HomeDisclosure";
import { HomeError } from "./HomeSection";
import type { HomeNavigation } from "./useHomeNavigation";

/** The diff behind each half of the work: the same request as the Git tab, so they share its answer. */
function diffParams(featureId: number, view: DiffFileView, targetBranch: string) {
  return view === "vs-target"
    ? { feature_id: featureId, mode: "branch", target_branch: targetBranch }
    : { feature_id: featureId, mode: "worktree" };
}

/**
 * One half of the work, committed or not: which one in words, how much moved,
 * and under it the files, unfolded for the half that `leads` until the user
 * says otherwise. Memoized: a Git status comes with every edit of the agent.
 */
export const HomeChangeGroup = memo(function HomeChangeGroup({
  featureId,
  view,
  targetBranch,
  leads,
  enabled,
  navigation,
}: {
  featureId: number;
  view: DiffFileView;
  targetBranch: string;
  leads: boolean;
  enabled: boolean;
  navigation: HomeNavigation;
}): ReactElement {
  const { t } = useUiTranslation();
  const [open, toggle] = useHomeDetail(featureId, `changes-${view}`, leads);
  const { data, error, isPending, refetch } = useGetChangedFiles(
    diffParams(featureId, view, targetBranch),
    { query: { enabled } },
  );
  const totals = useMemo(() => data && changeTotals(data), [data]);
  if (error) {
    return (
      <>
        <CommitStateLine view={view} leads={leads} />
        <HomeError
          message={apiErrorMessage(
            error,
            t("workspace.home.changes.loadFailed", "The changes could not be read"),
          )}
          onRetry={() => void refetch()}
        />
      </>
    );
  }
  // A commit and its revert: nothing to unfold.
  if (totals?.files === 0) return <CommitStateLine view={view} leads={leads} totals={totals} />;
  return (
    <HomeDisclosure
      open={open}
      onToggle={toggle}
      summary={<CommitState view={view} leads={leads} totals={totals} loading={isPending} />}
    >
      {data && (
        <HomeChangedFiles
          featureId={featureId}
          view={view}
          files={data}
          onOpen={(file) => navigation.openFileDiff(view, file)}
          onOpenAll={() => navigation.openGit(view)}
        />
      )}
    </HomeDisclosure>
  );
});

interface CommitStateProps {
  view: DiffFileView;
  /** The first line of the section. For what is committed: nothing is left to commit. */
  leads: boolean;
  totals?: ChangeTotals;
  loading?: boolean;
}

/** The state alone, as tall as the row that unfolds. */
export function CommitStateLine(props: CommitStateProps): ReactElement {
  return (
    <div className="flex min-h-7 items-center phone:min-h-11">
      <CommitState {...props} />
    </div>
  );
}

/**
 * Whether the code is committed, readable from the glyph, the color or the
 * words alone; then how many files and lines that is. What does not fit beside
 * the words goes under them.
 */
function CommitState({ view, leads, totals, loading = false }: CommitStateProps): ReactElement {
  const { t } = useUiTranslation();
  const uncommitted = view === "uncommitted";
  const Icon = uncommitted ? CircleDashedIcon : CircleCheckIcon;
  return (
    <span data-home-commit-state={view} className="flex min-w-0 flex-1 items-start gap-2 py-1">
      <Icon
        aria-hidden
        className={cn(
          "mt-0.5 size-4 shrink-0",
          PR_ICON_STYLE[uncommitted ? "unresolved" : "merged"],
        )}
      />
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
        <span
          className={cn(
            "text-sm leading-5 font-semibold",
            uncommitted ? TONE_TEXT.unresolved : leads && "text-(--row-tone-unread)",
          )}
        >
          {uncommitted
            ? t("workspace.home.changes.uncommitted", "Uncommitted")
            : leads
              ? t("workspace.home.changes.allCommitted", "Everything is committed")
              : t("workspace.home.changes.committed", "Committed")}
        </span>
        {totals && (
          <>
            <span className={HOME_META_CLASS}>
              {t("workspace.git.uncommittedFileRow.folderFiles", "{{count, number}} files", {
                count: totals.files,
                defaultValue_one: "{{count, number}} file",
              })}
            </span>
            <NumStat
              additions={totals.additions}
              deletions={totals.deletions}
              className="ml-auto gap-2 text-[13px] font-semibold"
              notice={totals.partial ? t("sidebar.row.partialDiffStats", "Partial") : undefined}
            />
          </>
        )}
        {loading && <Skeleton className="ml-auto h-3.5 w-20 self-center" />}
      </span>
    </span>
  );
}
