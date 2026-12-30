import type { ReactElement, ReactNode } from "react";
import { AlertTriangle, Info, Loader2 } from "lucide-react";

import { cn } from "@/lib/utils";

type NoticeTone = "info" | "warning" | "error" | "pending";

const ICONS = { info: Info, warning: AlertTriangle, error: AlertTriangle, pending: Loader2 };

/** One line of the form that says what stands in the way, and what to do about it. */
export function PullRequestNotice({
  tone,
  children,
  action,
}: {
  tone: NoticeTone;
  children: ReactNode;
  action?: ReactNode;
}): ReactElement {
  const Icon = ICONS[tone];
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border px-3 py-2 text-sm",
        tone === "error"
          ? "border-destructive/40 bg-destructive/10 text-destructive"
          : "border-border bg-card",
      )}
    >
      <span className="flex min-w-0 flex-1 basis-56 items-start gap-2">
        <Icon
          aria-hidden
          className={cn(
            "mt-0.5 size-4 shrink-0",
            tone === "warning" && "text-(--acc-yellow)",
            tone === "info" && "text-muted-foreground",
            tone === "pending" && "animate-spin text-muted-foreground",
          )}
        />
        <span data-selectable-text="" className="min-w-0 whitespace-pre-wrap wrap-anywhere">
          {children}
        </span>
      </span>
      {action}
    </div>
  );
}
