import type { ReactElement } from "react";
import { useNavigate } from "@tanstack/react-router";

import type { PrCreationPlan } from "@/api/generated";
import { Button } from "@/components/ui/button";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { FORGE_SETTINGS_ANCHOR } from "@/lib/settings-anchors";
import { selectGitDisplayStatus, useGitStatusStore } from "@/stores/useGitStatusStore";
import type { GitActivity } from "../gitActivity";
import { PullRequestNotice } from "./PullRequestNotice";
import type { PullRequestForm } from "./usePullRequestForm";

interface PullRequestNoticesProps {
  form: PullRequestForm;
  plan: PrCreationPlan;
  pushActivity: GitActivity;
  onPush: () => void;
  onCommit: () => void;
  onLeave: () => void;
}

/** What the user should know before sending, the blocking reason first. */
export function PullRequestNotices(props: PullRequestNoticesProps): ReactElement {
  const { form, plan } = props;
  return (
    <div className="space-y-2 empty:hidden">
      <BlockNotice {...props} />
      <ForgeNotice form={form} plan={plan} />
      <UncommittedNotice featureId={plan.feature_id} onCommit={props.onCommit} />
    </div>
  );
}

function BlockNotice({
  form,
  plan,
  pushActivity,
  onPush,
  onLeave,
}: PullRequestNoticesProps): ReactElement | null {
  const { t } = useUiTranslation();
  const target = plan.target_branch;
  switch (form.block) {
    case null:
      return null;
    case "same-branch":
      return (
        <PullRequestNotice tone="warning">
          {t(
            "workspace.git.createPullRequest.sameBranch",
            "This conversation is on {{branch}} itself. Choose another target branch.",
            { branch: target },
          )}
        </PullRequestNotice>
      );
    case "missing-target":
      return (
        <PullRequestNotice tone="warning">
          {t(
            "workspace.git.createPullRequest.missingTarget",
            "{{branch}} is not on the remote. Choose another target branch.",
            { branch: target },
          )}
        </PullRequestNotice>
      );
    case "nothing-to-propose":
      return (
        <PullRequestNotice tone="warning">
          {t(
            "workspace.git.createPullRequest.nothingToPropose",
            "This branch has no commit that {{branch}} does not already have.",
            { branch: target },
          )}
        </PullRequestNotice>
      );
    case "not-connected":
      return <NotConnectedNotice reason={form.forge?.error} onLeave={onLeave} />;
    case "not-pushed":
      return <NotPushedNotice plan={plan} activity={pushActivity} onPush={onPush} />;
  }
}

function notPushedText(plan: PrCreationPlan, t: UiTranslator): string {
  switch (plan.push_state) {
    case "diverged":
      return t(
        "workspace.git.createPullRequest.diverged",
        "This branch and its copy on the remote have diverged. Push it before creating the request.",
      );
    case "ahead":
      return t(
        "workspace.git.createPullRequest.unpushed",
        "{{count, number}} commits are not on the remote yet. Push them first.",
        {
          count: plan.unpushed_count,
          defaultValue_one: "{{count, number}} commit is not on the remote yet. Push it first.",
        },
      );
    default:
      return t(
        "workspace.git.createPullRequest.notPushed",
        "This branch is not on the remote yet. Push it first.",
      );
  }
}

function NotPushedNotice({
  plan,
  activity,
  onPush,
}: {
  plan: PrCreationPlan;
  activity: GitActivity;
  onPush: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const running = activity === "running";
  const text = running
    ? t("workspace.git.createPullRequest.pushing", "Pushing the branch…")
    : activity === "failed"
      ? t("workspace.git.createPullRequest.pushFailed", "The last push failed.")
      : notPushedText(plan, t);
  return (
    <PullRequestNotice
      tone={running ? "pending" : "warning"}
      action={
        <Button type="button" size="sm" variant="outline" className="phone:h-11" onClick={onPush}>
          {activity
            ? t("workspace.git.createPullRequest.viewPush", "View output")
            : t("workspace.git.createPullRequest.push", "Push…")}
        </Button>
      }
    >
      {text}
    </PullRequestNotice>
  );
}

function NotConnectedNotice({
  reason,
  onLeave,
}: {
  reason: string | null | undefined;
  onLeave: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const navigate = useNavigate();
  return (
    <PullRequestNotice
      tone="warning"
      action={
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="phone:h-11"
          onClick={() => {
            onLeave();
            void navigate({ to: "/settings", search: { section: FORGE_SETTINGS_ANCHOR } });
          }}
        >
          {t("workspace.git.featurePrView.connectAProvider", "Connect a provider")}
        </Button>
      }
    >
      {t(
        "workspace.git.createPullRequest.notConnected",
        "CadencR is not connected to this remote's host.",
      )}
      {reason ? <span className="block text-xs text-muted-foreground">{reason}</span> : null}
    </PullRequestNotice>
  );
}

/** What the forge said about the repository, or that it could not be asked. */
function ForgeNotice({
  form,
  plan,
}: {
  form: PullRequestForm;
  plan: PrCreationPlan;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const { forge, forgeError } = form;
  const failure =
    forge && !forge.setup_required && forge.error
      ? forge.error
      : forgeError
        ? apiErrorMessage(
            forgeError,
            t("workspace.git.createPullRequest.noAnswer", "The host did not answer."),
          )
        : null;
  if (failure) {
    return (
      <PullRequestNotice
        tone="warning"
        action={
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="phone:h-11"
            onClick={form.retry}
          >
            {t("common.retry", "Retry")}
          </Button>
        }
      >
        {t(
          "workspace.git.createPullRequest.notChecked",
          "Could not check for an existing request on this branch.",
        )}
        <span className="block text-xs text-muted-foreground">{failure}</span>
      </PullRequestNotice>
    );
  }
  if (forge?.cross_repository && forge.repository) {
    return (
      <PullRequestNotice tone="info">
        {t(
          "workspace.git.createPullRequest.opensInParentFromFork",
          "This repository is a fork: the request opens in {{repository}}. The text is written against {{branch}} in your fork, so keep that branch up to date.",
          { repository: forge.repository, branch: plan.target_branch },
        )}
      </PullRequestNotice>
    );
  }
  if (forge?.fork_parent) {
    return (
      <PullRequestNotice tone="info">
        {t(
          "workspace.git.createPullRequest.staysInFork",
          "This repository is a fork: the request stays inside it. To propose to {{repository}}, use the browser.",
          { repository: forge.fork_parent },
        )}
      </PullRequestNotice>
    );
  }
  return null;
}

/** From the live status: a form open for a while still says what is true. */
function UncommittedNotice({
  featureId,
  onCommit,
}: {
  featureId: number;
  onCommit: () => void;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const count = useGitStatusStore(
    (state) => selectGitDisplayStatus(featureId)(state)?.uncommitted_count ?? 0,
  );
  if (count === 0) return null;
  return (
    <PullRequestNotice
      tone="info"
      action={
        <Button type="button" size="sm" variant="outline" className="phone:h-11" onClick={onCommit}>
          {t("workspace.git.createPullRequest.commit", "Commit…")}
        </Button>
      }
    >
      {t(
        "workspace.git.createPullRequest.uncommittedChanges",
        "{{count, number}} uncommitted changes will not be included.",
        {
          count,
          defaultValue_one: "{{count, number}} uncommitted change will not be included.",
        },
      )}
    </PullRequestNotice>
  );
}
