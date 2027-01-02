import type { ReactElement } from "react";
import { GitMergeIcon } from "lucide-react";
import type { GitStatusSnapshot } from "@/api/generated";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import {
  selectGitCheckoutReadable,
  selectGitDisplayStatus,
  useGitStatusStore,
} from "@/stores/useGitStatusStore";
import { HOME_ROW_CLASS } from "./home-row";
import { CommitStateLine, HomeChangeGroup } from "./HomeChangeGroup";
import { HomeCodePath } from "./HomeCodePath";
import { HomeSection, type HomeSectionProps } from "./HomeSection";

/**
 * Whether the code is committed, first; then how much moved on each side of
 * that line, which files, and how far it is from the target branch.
 */
export function HomeChanges({ conversation, navigation }: HomeSectionProps): ReactElement | null {
  const { t } = useUiTranslation();
  const { featureId, active } = conversation;
  const snapshot = useGitStatusStore(selectGitDisplayStatus(featureId));
  const readable = useGitStatusStore(selectGitCheckoutReadable(featureId));
  if (!snapshot) return null;
  // Counted by the Git status, so the answer never waits for a diff.
  const toCommit = snapshot.uncommitted_count > 0;
  const onBranch = snapshot.ahead_of_target > 0;
  const group = {
    featureId,
    targetBranch: snapshot.target_branch,
    enabled: active && readable,
    navigation,
  };
  return (
    <HomeSection
      id="changes"
      openLabel={t("workspace.home.openGit", "Open the Git tab")}
      onOpen={() => navigation.openGit(!toCommit && onBranch ? "vs-target" : "uncommitted")}
    >
      <Conflicts snapshot={snapshot} onOpen={() => navigation.openGit("uncommitted")} />
      {toCommit && <HomeChangeGroup {...group} view="uncommitted" leads />}
      {onBranch && (
        // Set apart from the files of the other half.
        <div className={cn(toCommit && "pt-1.5")}>
          <HomeChangeGroup {...group} view="vs-target" leads={!toCommit} />
        </div>
      )}
      {!toCommit && !onBranch && <CommitStateLine view="vs-target" leads />}
      <HomeCodePath snapshot={snapshot} onOpen={navigation.openGit} />
    </HomeSection>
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
