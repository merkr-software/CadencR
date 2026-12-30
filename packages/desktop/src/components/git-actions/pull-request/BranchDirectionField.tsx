import type { ReactElement } from "react";
import { ArrowRight, Loader2 } from "lucide-react";

import type { PrCreationPlan } from "@/api/generated";
import { useUiTranslation } from "@/lib/i18n/ui";
import { editPullRequestDraft } from "@/stores/pull-request-draft-store";
import { TargetBranchField } from "./TargetBranchField";
import type { PullRequestForm } from "./usePullRequestForm";

interface BranchDirectionFieldProps {
  form: PullRequestForm;
  plan: PrCreationPlan;
}

/** "feature/work → main · 3 commits", the target being a picker. */
export function BranchDirectionField({ form, plan }: BranchDirectionFieldProps): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
      <code className="max-w-full min-w-0 truncate text-xs" title={plan.head_branch}>
        {plan.head_branch}
      </code>
      <ArrowRight
        className="size-4 shrink-0 text-muted-foreground"
        aria-label={t("workspace.git.createPullRequest.into", "into")}
      />
      <TargetBranchField
        target={form.draft.target ?? plan.target_branch}
        branches={plan.target_branches}
        disabled={form.draft.submitting}
        onPick={(target) => editPullRequestDraft(form.draftKey, { target })}
      />
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {form.planPending ? (
          <>
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
            {t("workspace.git.createPullRequest.readingBranch", "Reading the branch…")}
          </>
        ) : (
          t("workspace.git.createPullRequest.commitCount", "{{count, number}} commits", {
            count: plan.commit_count,
            defaultValue_one: "{{count, number}} commit",
          })
        )}
      </span>
    </div>
  );
}
