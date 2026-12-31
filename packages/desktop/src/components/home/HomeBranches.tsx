import { useState, type ReactElement } from "react";
import { ArrowRightIcon, GitBranchIcon } from "lucide-react";
import type { ThreadBranch } from "@/api/generated";
import { TargetBranchPicker } from "@/components/branch-chip/BranchPicker";
import { checkoutOf, threadBranchesOf } from "@/components/branch-chip/thread-branches";
import {
  AdaptivePopover,
  AdaptivePopoverContent,
  AdaptivePopoverTrigger,
} from "@/components/PhoneSheetMenu";
import { TONE_TEXT } from "@/components/PrStatusIndicators";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { selectGitDisplayStatus, useGitStatusStore } from "@/stores/useGitStatusStore";
import { HOME_INDENT_CLASS, HOME_META_CLASS } from "./home-row";
import { HomeSection, type HomeSectionProps } from "./HomeSection";

/** The branches of the conversation, each with where it goes: the target is one click from another. */
export function HomeBranches({ conversation, navigation }: HomeSectionProps): ReactElement | null {
  const { t } = useUiTranslation();
  const { featureId, projectId } = conversation;
  const snapshot = useGitStatusStore(selectGitDisplayStatus(featureId));
  if (!snapshot) return null;
  const branches = threadBranchesOf(snapshot);
  const checkout = checkoutOf(snapshot, branches);
  const sharedWith = snapshot.shared_with ?? [];
  return (
    <HomeSection
      id="branches"
      count={branches.length > 1 ? branches.length : undefined}
      openLabel={t("workspace.home.branches.open", "Open the branches in the Git tab")}
      onOpen={() => navigation.openGit("branches")}
    >
      {checkout && !checkout.branch && (
        <p className="flex min-h-7 min-w-0 items-center gap-2">
          <GitBranchIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate font-mono text-xs">{checkout.name}</span>
          <span className={cn("shrink-0", HOME_META_CLASS)}>
            {t(
              "workspace.git.unlinkedCheckoutRow.notOneOfThisConversationSBranches",
              "Not one of this conversation's branches",
            )}
          </span>
        </p>
      )}
      <ul>
        {branches.map((branch) => (
          <BranchLine
            key={branch.name}
            featureId={featureId}
            projectId={projectId}
            branch={branch}
            divergence={
              branch.is_current
                ? { ahead: snapshot.ahead_of_target, behind: snapshot.behind_target ?? 0 }
                : undefined
            }
          />
        ))}
      </ul>
      {sharedWith.length > 0 && (
        <p className={cn(HOME_INDENT_CLASS, "py-1 leading-4 text-pretty", HOME_META_CLASS)}>
          {t(
            "workspace.git.threadBranchesPanel.sharedWorktree",
            "Worktree shared with {{conversations}}. Changes here affect their view too.",
            { conversations: sharedWith.map(({ title }) => title).join(", ") },
          )}
        </p>
      )}
    </HomeSection>
  );
}

/** A branch and its target; the one checked out stands out, with its distance to the target. */
function BranchLine({
  featureId,
  projectId,
  branch,
  divergence,
}: {
  featureId: number;
  projectId: number;
  branch: ThreadBranch;
  divergence?: { ahead: number; behind: number };
}): ReactElement {
  return (
    <li
      data-home-branch={branch.name}
      aria-current={branch.is_current || undefined}
      className="flex min-h-7 min-w-0 items-center gap-2 font-mono text-xs phone:min-h-11"
    >
      <span aria-hidden className="grid size-4 shrink-0 place-items-center">
        <span
          className={cn(
            "size-2 rounded-full",
            branch.is_current ? "bg-[var(--acc-purple)]" : "border border-muted-foreground/60",
          )}
        />
      </span>
      <span
        title={branch.name}
        className={cn(
          "min-w-0 truncate",
          branch.is_current ? "font-medium" : "text-muted-foreground",
        )}
      >
        {branch.name}
      </span>
      <ArrowRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      <TargetButton featureId={featureId} projectId={projectId} branch={branch} />
      {divergence && (
        <span className={cn("ml-auto flex shrink-0 gap-1.5 pl-2 font-semibold", HOME_META_CLASS)}>
          <span className={divergence.ahead > 0 ? "text-[var(--chip-blue-fg)]" : undefined}>
            ↑{divergence.ahead}
          </span>
          <span className={divergence.behind > 0 ? TONE_TEXT.blocked : undefined}>
            ↓{divergence.behind}
          </span>
        </span>
      )}
    </li>
  );
}

function TargetButton({
  featureId,
  projectId,
  branch,
}: {
  featureId: number;
  projectId: number;
  branch: ThreadBranch;
}): ReactElement {
  const { t } = useUiTranslation();
  const [open, setOpen] = useState(false);
  const title = t("workspace.git.threadBranchRow.changeTargetBranch", "Change target branch");
  return (
    <AdaptivePopover open={open} onOpenChange={setOpen}>
      <AdaptivePopoverTrigger asChild>
        <button
          type="button"
          title={title}
          aria-label={t(
            "workspace.git.threadBranchRow.changeTargetOfBranch",
            "Change target of {{branch}}",
            { branch: branch.name },
          )}
          className="-mx-1 max-w-[45%] shrink-0 truncate rounded-sm px-1 py-0.5 text-muted-foreground outline-none transition-colors duration-150 hover:bg-foreground/[0.05] hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring aria-expanded:bg-foreground/[0.05] aria-expanded:text-foreground phone:hit-area"
        >
          {branch.target_branch ??
            t("workspace.git.threadBranchRow.defaultTarget", "default target")}
        </button>
      </AdaptivePopoverTrigger>
      <AdaptivePopoverContent align="end" className="w-80 p-0" sheetTitle={title}>
        <TargetBranchPicker
          featureId={featureId}
          projectId={projectId}
          branch={branch.name}
          currentTarget={branch.target_branch}
          onPicked={() => setOpen(false)}
        />
      </AdaptivePopoverContent>
    </AdaptivePopover>
  );
}
