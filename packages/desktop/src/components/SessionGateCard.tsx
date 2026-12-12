import { CheckCircle2Icon, CircleHelpIcon, ExternalLinkIcon, ShieldAlertIcon } from "lucide-react";
import { memo, type ReactElement, type ReactNode } from "react";
import { sessionGateKindLabel, SessionGateDetails } from "@/components/SessionGateDetails";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { SessionGateEnvelope } from "@/lib/session-gate";
import { cn } from "@/lib/utils";

/** Whether the child's gate still waits; unknown when its state could not be read. */
export type SessionGateCardState = "pending" | "resolved" | "unknown";

export interface SessionGateCardLink {
  /** The child conversation's name, and where it runs. */
  label: ReactNode;
  title: string;
  /** Null when the conversation can't be opened from here. */
  onOpen: (() => void) | null;
}

/**
 * A gate a child conversation raised, relayed to the conversation that
 * follows it: here or on another machine of the mesh.
 */
export const SessionGateCard = memo(function SessionGateCard({
  gate,
  state,
  link,
}: {
  gate: Pick<SessionGateEnvelope, "kind" | "payload" | "requestId">;
  state: SessionGateCardState;
  link: SessionGateCardLink;
}): ReactElement {
  const { t } = useUiTranslation();
  const isPending = state === "pending";
  const StateIcon =
    state === "pending"
      ? ShieldAlertIcon
      : state === "resolved"
        ? CheckCircle2Icon
        : CircleHelpIcon;
  return (
    <aside
      data-gate-state={state}
      className={cn(
        "mx-auto my-2 w-full max-w-[85%] overflow-hidden rounded-lg border shadow-sm",
        isPending ? "border-amber-500/30 bg-amber-500/[0.035]" : "border-border/60 bg-muted/15",
      )}
    >
      <header
        className={cn(
          "flex flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-2",
          isPending ? "border-amber-500/20 bg-amber-500/[0.055]" : "border-border/50 bg-muted/20",
        )}
      >
        <span
          className={cn(
            "flex items-center gap-1.5",
            isPending ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground",
          )}
        >
          <StateIcon className="size-3.5" aria-hidden="true" />
          <span className="text-[11px] font-semibold capitalize">
            {t("conversation.composer.sessionGateBlock.childGate", "Child {{kind}}", {
              kind: sessionGateKindLabel(t, gate.kind),
            })}
          </span>
        </span>
        <button
          type="button"
          onClick={link.onOpen ?? undefined}
          disabled={link.onOpen === null}
          className="group flex min-w-0 items-center gap-1 text-[11px] font-medium text-foreground hover:text-primary disabled:pointer-events-none"
          title={link.title}
        >
          {link.label}
          <ExternalLinkIcon
            className="size-3 shrink-0 text-muted-foreground transition-colors group-hover:text-primary"
            aria-hidden="true"
          />
        </button>
        <span className="ml-auto rounded-full border border-border/70 bg-background/45 px-2 py-0.5 text-[9px] font-medium text-muted-foreground">
          {state === "pending"
            ? t("conversation.composer.sessionGateBlock.parentCanRespond", "Parent can respond")
            : state === "resolved"
              ? t("conversation.composer.sessionGateBlock.resolved", "Resolved")
              : t("conversation.composer.sessionGateBlock.stateUnavailable", "State unavailable")}
        </span>
      </header>
      <div className="px-3 py-2.5">
        <SessionGateDetails gate={gate} />
      </div>
      <footer className="border-t border-border/50 px-3 py-1.5 font-mono text-[9px] text-muted-foreground/80">
        {t("conversation.composer.sessionGateBlock.request", "Request {{id}}", {
          id: gate.requestId,
        })}
      </footer>
    </aside>
  );
});
