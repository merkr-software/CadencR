import { useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, Copy, RotateCw } from "lucide-react";
import type { CloneError } from "@/api/generated";
import { Button } from "@/components/ui/button";
import { copyToClipboard } from "@/lib/clipboard";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cloneErrorHint, cloneErrorTitle, type CloneFailureText } from "@/lib/project-clone";
import { cn } from "@/lib/utils";

/**
 * Why a clone failed: the cause in plain words, what to do, git's own output
 * behind a toggle, and the Retry / Copy git command actions. A cancelled
 * clone gets the same card in neutral tones: nothing went wrong. `text`
 * replaces the summary and hint when the client, not the clone, failed.
 */
export function CloneErrorCard({
  error,
  host,
  text,
  onRetry,
}: {
  error: CloneError;
  host: string;
  text?: CloneFailureText;
  onRetry: () => void;
}) {
  const { t } = useUiTranslation();
  const [showOutput, setShowOutput] = useState(false);
  const cancelled = error.code === "cancelled";
  const title = text?.title ?? cloneErrorTitle(error);
  const hint = text ? text.hint : cloneErrorHint(error, host);
  return (
    <div
      role={cancelled ? "status" : "alert"}
      data-clone-error={error.code}
      className={cn(
        "flex flex-col gap-2 rounded-lg border p-3",
        cancelled ? "border-border bg-muted/40" : "border-destructive/30 bg-destructive/5",
      )}
    >
      <div className="flex items-start gap-2">
        <AlertTriangle
          className={cn(
            "mt-0.5 size-4 shrink-0",
            cancelled ? "text-muted-foreground" : "text-destructive",
          )}
          aria-hidden
        />
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-sm font-semibold text-foreground">{title}</p>
          {hint ? <p className="text-xs leading-5 text-muted-foreground">{hint}</p> : null}
        </div>
      </div>
      {error.raw_output ? (
        <div className="flex flex-col gap-1.5">
          <button
            type="button"
            onClick={() => setShowOutput((shown) => !shown)}
            aria-expanded={showOutput}
            className="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            {showOutput ? (
              <ChevronDown className="size-3" aria-hidden />
            ) : (
              <ChevronRight className="size-3" aria-hidden />
            )}
            {/* Git's output comes with the command that printed it; anything else is the service's words. */}
            {error.git_command
              ? t("project.clone.gitOutput", "Git output")
              : t("project.clone.details", "Details")}
          </button>
          {showOutput ? (
            <pre className="max-h-48 overflow-auto rounded-md bg-[var(--code-bg)] p-3 font-mono text-xs whitespace-pre-wrap break-all text-[var(--code-fg)]">
              {error.raw_output}
            </pre>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button type="button" size="sm" variant="outline" onClick={onRetry}>
          <RotateCw aria-hidden />
          {t("common.retry", "Retry")}
        </Button>
        {error.git_command ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() =>
              void copyToClipboard(
                error.git_command,
                t("project.clone.commandCopied", "Git command copied"),
              )
            }
          >
            <Copy aria-hidden />
            {t("project.clone.copyCommand", "Copy git command")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
