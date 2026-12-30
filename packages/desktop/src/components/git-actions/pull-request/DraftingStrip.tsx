import type { ReactElement } from "react";
import { RefreshCw, Sparkles, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useUiTranslation } from "@/lib/i18n/ui";
import { takeDraftedText } from "@/stores/pull-request-draft-store";
import { DraftingOrb } from "./DraftingOrb";
import type { PullRequestForm } from "./usePullRequestForm";

/**
 * Who wrote the text below, and how to get another one. It keeps its place
 * from the first draft on, so no answer moves the field being typed in.
 */
export function DraftingStrip({ form }: { form: PullRequestForm }): ReactElement | null {
  const { t } = useUiTranslation();
  const { draft, drafting, draftKey, redraft } = form;
  const typed = draft.title !== null || draft.body !== null;
  // Typed over a text about former commits: only a new one can be offered.
  if (!drafting && !(typed && draft.drafting)) return null;
  const status = drafting?.status;
  return (
    <div className="flex min-h-11 phone:min-h-16 items-center gap-2.5 border-b border-border/60 px-4 py-1.5 text-xs text-muted-foreground">
      <span className="flex size-[22px] shrink-0 items-center justify-center">
        {status === "running" ? (
          <DraftingOrb />
        ) : status === "failed" ? (
          <TriangleAlert className="size-4 text-[var(--acc-yellow)]" aria-hidden />
        ) : (
          <Sparkles className="size-4 text-primary" aria-hidden />
        )}
      </span>
      <div role="status" className="min-w-0 flex-1 wrap-anywhere">
        <DraftingMessage form={form} typed={typed} />
      </div>
      {status !== "running" && !draft.submitting && form.canRedraft && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="shrink-0 text-muted-foreground phone:hit-area"
          onClick={status === "done" && typed ? () => takeDraftedText(draftKey) : redraft}
        >
          <RefreshCw aria-hidden />
          {status === "failed"
            ? t("common.retry", "Retry")
            : typed && drafting
              ? t("workspace.git.createPullRequest.useAiText", "Use the AI's text")
              : t("workspace.git.createPullRequest.draftAgain", "Draft again")}
        </Button>
      )}
    </div>
  );
}

function DraftingMessage({ form, typed }: { form: PullRequestForm; typed: boolean }): ReactElement {
  const { t } = useUiTranslation();
  const { drafting } = form;
  if (drafting?.status === "running") {
    return (
      <>
        <span className="drafting-words font-medium text-foreground">
          {t(
            "workspace.git.createPullRequest.aiWriting",
            "AI is writing the title and description…",
          )}
        </span>{" "}
        <span>
          {typed
            ? t("workspace.git.createPullRequest.aiWritingKept", "What you typed stays.")
            : t("workspace.git.createPullRequest.aiWritingHint", "You can already type over it.")}
        </span>
      </>
    );
  }
  if (drafting?.status === "failed") {
    // The text below is the AI's former one, or the user's own.
    return drafting.text || typed ? (
      <>{drafting.error}</>
    ) : (
      <>
        {t(
          "workspace.git.createPullRequest.filledFromCommits",
          "Filled from your commits. {{reason}}",
          { reason: drafting.error ?? "" },
        )}
      </>
    );
  }
  return (
    <>
      {typed
        ? t("workspace.git.createPullRequest.aiKept", "Your changes to the text are kept.")
        : t(
            "workspace.git.createPullRequest.aiWritten",
            "Written by AI. Read it before you create it.",
          )}
    </>
  );
}
