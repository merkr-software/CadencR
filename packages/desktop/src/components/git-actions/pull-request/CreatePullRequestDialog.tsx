import { useCallback, type ReactElement } from "react";
import { ExternalLink, Loader2 } from "lucide-react";

import type { PrSummary } from "@/api/generated";
import { DialogSubmitHint, KeyboardOnlyShortcutHint } from "@/components/KbdShortcut";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PopoverModality } from "@/components/ui/popover";
import { apiErrorMessage } from "@/lib/api-errors";
import { trackFeature } from "@/lib/feature-usage";
import { useUiTranslation } from "@/lib/i18n/ui";
import { openExternalUrl } from "@/lib/open-external";
import { openPullRequestExternally } from "@/lib/pr-merge";
import { selectGitDisplayStatus, useGitStatusStore } from "@/stores/useGitStatusStore";
import type { GitActivity } from "../gitActivity";
import { useDialogSubmitShortcut } from "../useDialogSubmitShortcut";
import { BranchDirectionField } from "./BranchDirectionField";
import { PullRequestComposer } from "./PullRequestComposer";
import { PullRequestNotice } from "./PullRequestNotice";
import { PullRequestNotices } from "./PullRequestNotices";
import { createProposalLabel, proposalExistsLabel } from "./pullRequestLabels";
import { usePullRequestForm, type PullRequestForm } from "./usePullRequestForm";

const ESC_KEYS: string[] = ["esc"];

export interface CreatePullRequestDialogProps {
  featureId: number;
  /** A push sent to the background, which this form waits for. */
  pushActivity: GitActivity;
  /** Both open their own dialog, and come back here when it closes. */
  onPush: () => void;
  onCommit: () => void;
  onOpenChange: (open: boolean) => void;
}

/**
 * Writes and opens the branch's pull request. Nothing leaves this machine
 * before the user presses the button: the text is only a proposal, and a
 * branch missing from the remote is pushed from its own dialog.
 */
export default function CreatePullRequestDialog({
  featureId,
  pushActivity,
  onPush,
  onCommit,
  onOpenChange,
}: CreatePullRequestDialogProps): ReactElement {
  const { t } = useUiTranslation();
  const close = useCallback((): void => onOpenChange(false), [onOpenChange]);
  const form = usePullRequestForm(featureId, close);
  const hostLabel = useGitStatusStore(
    (state) => selectGitDisplayStatus(featureId)(state)?.action_label,
  );
  const statusCompareUrl = useGitStatusStore(
    (state) => selectGitDisplayStatus(featureId)(state)?.compare_url,
  );
  const { plan, existing } = form;
  const viewExisting = useCallback((): void => {
    if (!existing) return;
    void openPullRequestExternally(existing);
    close();
  }, [close, existing]);
  useDialogSubmitShortcut({
    open: true,
    enabled: existing !== null || form.canSubmit,
    onSubmit: existing ? viewExisting : form.submit,
  });
  const createLabel = createProposalLabel(plan?.pr_label ?? hostLabel, t);
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-2xl">
        <PopoverModality>
          <DialogHeader className="min-w-0 pr-6 text-left">
            <DialogTitle>{createLabel}</DialogTitle>
            {plan && !existing && <BranchDirectionField form={form} plan={plan} />}
          </DialogHeader>
          <DialogBody className="space-y-4">
            {existing ? (
              <ExistingPullRequest pr={existing} />
            ) : plan ? (
              <>
                <PullRequestNotices
                  form={form}
                  plan={plan}
                  pushActivity={pushActivity}
                  onPush={onPush}
                  onCommit={onCommit}
                  onLeave={close}
                />
                <PullRequestComposer key={form.draftKey} form={form} plan={plan} />
              </>
            ) : (
              <PlanPlaceholder form={form} />
            )}
          </DialogBody>
          <div className="min-w-0 space-y-3">
            {/* A missing connection already has its own notice, with the way out. */}
            {form.draft.error && !existing && form.block !== "not-connected" && (
              <PullRequestNotice tone="error">{form.draft.error}</PullRequestNotice>
            )}
            <CreationFooter
              form={form}
              existing={existing}
              createLabel={createLabel}
              compareUrl={plan?.compare_url ?? statusCompareUrl ?? null}
              onView={viewExisting}
              onClose={close}
            />
          </div>
        </PopoverModality>
      </DialogContent>
    </Dialog>
  );
}

/** Before the branch is read: what is being waited for, or why it can't be. */
function PlanPlaceholder({ form }: { form: PullRequestForm }): ReactElement {
  const { t } = useUiTranslation();
  if (!form.planError) {
    return (
      <PullRequestNotice tone="pending">
        {t("workspace.git.createPullRequest.readingBranch", "Reading the branch…")}
      </PullRequestNotice>
    );
  }
  return (
    <PullRequestNotice
      tone="error"
      action={
        <Button type="button" size="sm" variant="outline" onClick={form.retry}>
          {t("common.retry", "Retry")}
        </Button>
      }
    >
      {apiErrorMessage(
        form.planError,
        t("workspace.git.createPullRequest.planFailed", "The branch could not be read."),
      )}
    </PullRequestNotice>
  );
}

function ExistingPullRequest({ pr }: { pr: PrSummary }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div className="space-y-1 rounded-md border border-border bg-card p-3 text-sm">
      <p className="font-medium">{proposalExistsLabel(pr.pr_label, pr.number, t)}</p>
      <p className="wrap-anywhere">{pr.title}</p>
      <p className="font-mono text-xs text-muted-foreground wrap-anywhere">
        {pr.source_branch} → {pr.target_branch}
      </p>
    </div>
  );
}

interface CreationFooterProps {
  form: PullRequestForm;
  existing: PrSummary | null;
  createLabel: string;
  compareUrl: string | null;
  onView: () => void;
  onClose: () => void;
}

function CreationFooter({
  form,
  existing,
  createLabel,
  compareUrl,
  onView,
  onClose,
}: CreationFooterProps): ReactElement {
  const { t } = useUiTranslation();
  const { submitting } = form.draft;
  return (
    <DialogFooter>
      {compareUrl && !existing && (
        <Button
          type="button"
          variant="ghost"
          className="text-muted-foreground sm:mr-auto phone:h-11"
          disabled={submitting}
          onClick={() => {
            trackFeature("git_pr_create");
            void openExternalUrl(
              compareUrl,
              t(
                "workspace.git.createPullRequest.browserFailed",
                "Couldn't open the page in your browser.",
              ),
            );
          }}
        >
          <ExternalLink aria-hidden />
          {t("workspace.git.createPullRequest.openInBrowser", "Open in browser")}
        </Button>
      )}
      <Button type="button" variant="outline" className="phone:h-11" onClick={onClose}>
        {submitting || existing ? t("common.close", "Close") : t("common.cancel", "Cancel")}
        <KeyboardOnlyShortcutHint keys={ESC_KEYS} />
      </Button>
      {existing ? (
        <Button type="button" className="phone:h-11" onClick={onView}>
          <ExternalLink aria-hidden />
          {t("workspace.git.createPullRequest.view", "View")}
          <DialogSubmitHint />
        </Button>
      ) : (
        <Button
          type="button"
          className="phone:h-11"
          disabled={!form.canSubmit}
          onClick={form.submit}
        >
          {submitting && <Loader2 className="animate-spin" aria-hidden />}
          {submitting
            ? t("workspace.git.createPullRequest.creating", "Creating…")
            : form.draft.draft
              ? t("workspace.git.createPullRequest.createDraft", "Create draft")
              : createLabel}
          <DialogSubmitHint />
        </Button>
      )}
    </DialogFooter>
  );
}
