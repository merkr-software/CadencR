import { useUiTranslation } from "@/lib/i18n/ui";
/**
 * Which of the conversation's pull requests the PR pane shows: one tab per
 * branch, the current branch first, every tab at the same weight. Opening a
 * proposal on its host is the band's `Open` button; picking one here swaps the
 * pane to it, threads included.
 */
import { memo, type ReactElement } from "react";
import { GitBranchIcon } from "lucide-react";

import { prStatusLabel, PrToneDot } from "@/components/PrStatusIndicators";
import { ViewTabList } from "@/components/view-tabs/ViewTabList";
import {
  VIEW_ROW_CLASS,
  VIEW_TAB_FOCUS_CLASS,
  viewTabClass,
} from "@/components/view-tabs/view-tab-classes";
import { branchTail, type ThreadPr } from "@/lib/thread-prs";
import { cn } from "@/lib/utils";

export interface PrSwitcherTab {
  /** `null` for the current branch's tab. */
  prNumber: number | null;
  branch: string;
  /** Absent for a current branch that has no proposal yet. */
  pr?: ThreadPr;
}

export const PrSwitcher = memo(function PrSwitcher({
  tabs,
  selected,
  onSelect,
}: {
  tabs: readonly PrSwitcherTab[];
  /** The shown tab's `prNumber`. */
  selected: number | null;
  onSelect: (prNumber: number | null) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div className={VIEW_ROW_CLASS}>
      <ViewTabList
        label={t(
          "workspace.git.prSwitcher.pullRequestsOfThisConversation",
          "Pull requests of this conversation",
        )}
        activeKey={String(selected ?? "current")}
        count={tabs.length}
        picksOnArrow
      >
        {tabs.map((tab) => (
          <SwitcherTab
            key={tab.prNumber ?? "current"}
            tab={tab}
            active={tab.prNumber === selected}
            onSelect={onSelect}
          />
        ))}
      </ViewTabList>
    </div>
  );
});

function SwitcherTab({
  tab,
  active,
  onSelect,
}: {
  tab: PrSwitcherTab;
  active: boolean;
  onSelect: (prNumber: number | null) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const label = tab.pr
    ? prStatusLabel(tab.pr)
    : t("workspace.git.prSwitcher.noPullRequestYet", "No pull request yet");
  const isCurrent = tab.prNumber === null;
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      data-pr-switcher-tab={tab.prNumber ?? "current"}
      onClick={() => onSelect(tab.prNumber)}
      title={
        isCurrent
          ? t(
              "workspace.git.prSwitcher.branchProposalLocal",
              "{{branch}} (current branch): {{proposal}}",
              { branch: tab.branch, proposal: label },
            )
          : t("workspace.git.prSwitcher.branchProposalRemote", "{{branch}}: {{proposal}}", {
              branch: tab.branch,
              proposal: label,
            })
      }
      className={cn(viewTabClass(active), VIEW_TAB_FOCUS_CLASS, "max-w-64")}
    >
      {isCurrent && (
        <GitBranchIcon
          className="size-3 shrink-0"
          aria-label={t("workspace.git.prSwitcher.currentBranch", "Current branch")}
          role="img"
        />
      )}
      {tab.pr ? (
        <>
          <PrToneDot health={tab.pr} />
          <span className="shrink-0 tabular-nums">#{tab.pr.pr.number}</span>
        </>
      ) : null}
      <span className="min-w-0 truncate">{branchTail(tab.branch)}</span>
    </button>
  );
}
