import { memo, type ReactElement } from "react";
import { GitBranch, Loader2 } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { formatAgo } from "@/lib/date-utils";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { ImportCandidate } from "@/lib/imports/import-candidates";
import { ProviderIcon, useProviderMetadata } from "@/lib/provider-icons";
import { cn } from "@/lib/utils";

interface ImportConversationRowProps {
  candidate: ImportCandidate;
  selected: boolean;
  /** Being imported right now. */
  busy: boolean;
  /** Its branch, where no group title says it. */
  showBranch?: boolean;
  onToggle: (candidate: ImportCandidate) => void;
}

/** One conversation to import. The whole row is its checkbox's label, so its target. */
export const ImportConversationRow = memo(function ImportConversationRow({
  candidate,
  selected,
  busy,
  showBranch = false,
  onToggle,
}: ImportConversationRowProps): ReactElement {
  const { t, i18n } = useUiTranslation();
  const agent = useProviderMetadata(candidate.provider)?.label ?? candidate.provider;
  const { title, message_count, modified_at, already_imported, location } = candidate.conversation;
  const details = [
    already_imported ? t("conversation.import.alreadyImported", "Already imported") : null,
    message_count == null
      ? null
      : t("conversation.import.messageCount", {
          count: message_count,
          defaultValue_one: "{{count}} message",
          defaultValue_other: "{{count}} messages",
        }),
    formatAgo(modified_at, i18n.language),
  ].filter((detail) => detail !== null);
  return (
    <label
      className={cn(
        "flex min-h-12 items-center gap-3 px-5 py-1.5 transition-colors duration-100 phone:min-h-14 phone:px-4",
        already_imported || busy ? "cursor-default" : "cursor-pointer hover:bg-accent/40",
      )}
    >
      {busy ? (
        <Loader2
          className="size-4 shrink-0 animate-spin text-muted-foreground"
          aria-label={t("conversation.import.importing", "Importing conversations…")}
        />
      ) : (
        <Checkbox
          data-import-checkbox=""
          checked={already_imported || selected}
          disabled={already_imported}
          onCheckedChange={() => onToggle(candidate)}
        />
      )}
      <ProviderIcon
        providerId={candidate.provider}
        alt={agent}
        className={cn("size-4 shrink-0 rounded-sm", already_imported && "opacity-60")}
      />
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block truncate text-[13px] font-medium",
            already_imported && "text-muted-foreground",
          )}
          title={title}
        >
          {title}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
          <span className="shrink-0">{details.join(" · ")}</span>
          {showBranch && location.branch ? (
            <span className="flex min-w-0 items-center gap-1 font-mono">
              <GitBranch className="size-3 shrink-0" aria-hidden />
              <span className="truncate">{location.branch}</span>
            </span>
          ) : null}
        </span>
      </span>
    </label>
  );
});
