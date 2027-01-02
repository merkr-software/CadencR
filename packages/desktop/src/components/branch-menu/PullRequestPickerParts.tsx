import type { ReactElement } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowRightIcon, Loader2Icon } from "lucide-react";

import type { OpenPr } from "@/api/generated";
import { Button } from "@/components/ui/button";
import { apiErrorCode, apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { FORGE_SETTINGS_ANCHOR } from "@/lib/settings-anchors";
import { cn } from "@/lib/utils";
import { branchRowClass } from "./BranchPickerParts";

/** The forge is not connected: the answer is a trip to the settings, not a retry. */
const FORGE_SETUP_CODE = "PR_FORGE_SETUP";

export function PullRequestOption({
  pr,
  isActive,
  attached,
  pending,
  disabled,
  onSelect,
}: {
  pr: OpenPr;
  isActive: boolean;
  attached: boolean;
  pending: boolean;
  disabled: boolean;
  onSelect: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <button
      type="button"
      data-pull-request-option={pr.number}
      disabled={disabled || attached}
      onClick={onSelect}
      className={cn(
        branchRowClass({ isSelected: false, isActive: isActive && !attached }),
        "px-3 text-xs disabled:opacity-60",
      )}
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate phone:text-sm" title={pr.title}>
          <span className="font-mono text-muted-foreground tabular-nums">#{pr.number}</span>{" "}
          {pr.title}
        </span>
        <span className="flex min-w-0 items-center gap-1 font-mono text-muted-foreground">
          <span className="truncate">{pr.source_branch}</span>
          <ArrowRightIcon aria-hidden className="size-3 shrink-0" />
          <span className="max-w-40 shrink-0 truncate">{pr.target_branch}</span>
        </span>
      </span>
      {pending && <Loader2Icon className="size-3.5 shrink-0 animate-spin" />}
      {attached && (
        <span className="shrink-0 text-muted-foreground">
          {t("workspace.git.pullRequestPicker.attached", "attached")}
        </span>
      )}
    </button>
  );
}

export function NoPullRequest({ searched }: { searched: boolean }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <p className="p-3 text-center text-sm text-muted-foreground">
      {searched
        ? t("workspace.git.pullRequestPicker.noMatch", "None matches. Paste a link or a number.")
        : t("workspace.git.pullRequestPicker.noneOpen", "None is open. Paste a link or a number.")}
    </p>
  );
}

export function PullRequestListFailure({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const navigate = useNavigate();
  const setup = apiErrorCode(error) === FORGE_SETUP_CODE;
  return (
    <div className="flex flex-col items-start gap-2 px-3 py-3 text-xs phone:px-4 phone:text-sm">
      <p role="alert" className={cn("text-pretty", !setup && "text-destructive")}>
        {apiErrorMessage(
          error,
          t("workspace.git.pullRequestPicker.loadFailed", "Could not list the pull requests."),
        )}
      </p>
      {setup ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="phone:h-11"
          onClick={() =>
            void navigate({ to: "/settings", search: { section: FORGE_SETTINGS_ANCHOR } })
          }
        >
          {t("workspace.git.featurePrView.connectAProvider", "Connect a provider")}
        </Button>
      ) : (
        <Button type="button" size="xs" variant="outline" className="phone:h-11" onClick={onRetry}>
          {t("common.retry", "Retry")}
        </Button>
      )}
    </div>
  );
}

/** What the search names but the list does not have: attached by its number. */
export function AttachByNumber({
  number,
  isActive,
  pending,
  disabled,
  onSelect,
}: {
  number: number;
  isActive: boolean;
  pending: boolean;
  disabled: boolean;
  onSelect: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onSelect}
      className={cn(branchRowClass({ isSelected: false, isActive }), "px-3 disabled:opacity-50")}
    >
      <span className="flex-1">
        {t("workspace.git.pullRequestPicker.attachNumber", "Attach #{{number}}", { number })}
      </span>
      {pending && <Loader2Icon className="size-3.5 animate-spin" />}
    </button>
  );
}
