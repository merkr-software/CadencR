import { useState, type ReactElement } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { Virtuoso } from "react-virtuoso";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useImportSources } from "@/hooks/useImportSources";
import { useUiTranslation } from "@/lib/i18n/ui";
import {
  isImportable,
  latestFirst,
  selectionState,
  toggleCandidates,
  type ImportCandidate,
} from "@/lib/imports/import-candidates";
import { startImportRun } from "@/lib/imports/import-runner";
import { ProviderIcon, useProviderMetadata } from "@/lib/provider-icons";
import { cn } from "@/lib/utils";
import { useImportRun } from "@/stores/import-run-store";
import { ImportConversationRow } from "./ImportConversationRow";
import { ImportRunStatus } from "./ImportRunStatus";

/**
 * Offers a new project the conversations its agents already had there. Absent
 * until some are found, and silent about the agents without any: the project
 * settings say why. Everything found is ticked, nothing is imported before the
 * click, and the import goes on once this is closed.
 */
export function FoundConversations({ projectId }: { projectId: number }): ReactElement | null {
  const { t } = useUiTranslation();
  const client = useQueryClient();
  const { sources } = useImportSources(projectId);
  const run = useImportRun(projectId);
  // What the user took out, so that an agent read later comes in ticked too.
  const [left, setLeft] = useState<ReadonlySet<string>>(() => new Set<string>());

  if (run) {
    return (
      <SettingsCard className="shrink-0">
        <ImportRunStatus projectId={projectId} run={run} />
      </SettingsCard>
    );
  }
  const found = sources
    .map(({ provider, candidates }) => ({
      provider,
      candidates: latestFirst(candidates.filter(isImportable)),
    }))
    .filter(({ candidates }) => candidates.length > 0);
  const all = found.flatMap(({ candidates }) => candidates);
  if (all.length === 0) return null;
  const picked = all.filter(({ key }) => !left.has(key));
  return (
    <SettingsCard className="shrink-0 animate-in fade-in-0 duration-200">
      <div className="space-y-1 px-5 pt-4 pb-3 phone:px-4">
        <h3 role="status" className="text-sm font-semibold">
          {t("conversation.import.foundCount", {
            count: all.length,
            defaultValue_one: "{{count}} conversation found",
            defaultValue_other: "{{count}} conversations found",
          })}
        </h3>
        <p className="text-xs text-pretty text-muted-foreground">
          {t(
            "conversation.import.foundDescription",
            "Your agents have already worked on this project. Import these conversations to continue them here, now or later in the project settings.",
          )}
        </p>
      </div>
      <ul className="divide-y divide-border/60 border-y border-border/60">
        {found.map(({ provider, candidates }) => (
          <FoundAgent
            key={provider}
            provider={provider}
            candidates={candidates}
            left={left}
            onToggle={(toggled) => setLeft((previous) => toggleCandidates(previous, toggled))}
          />
        ))}
      </ul>
      <div className="flex justify-end px-5 py-3 phone:px-4">
        <Button
          type="button"
          variant="raised"
          size="sm"
          className="phone:h-11"
          disabled={picked.length === 0}
          onClick={() => startImportRun(client, projectId, picked)}
        >
          {t("conversation.import.importCount", {
            count: picked.length,
            defaultValue_zero: "Import",
            defaultValue_one: "Import {{count}} conversation",
            defaultValue_other: "Import {{count}} conversations",
          })}
        </Button>
      </div>
    </SettingsCard>
  );
}

/** One agent's conversations: all at once, or one by one once opened. */
function FoundAgent({
  provider,
  candidates,
  left,
  onToggle,
}: {
  provider: string;
  candidates: readonly ImportCandidate[];
  left: ReadonlySet<string>;
  onToggle: (candidates: readonly ImportCandidate[]) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const [open, setOpen] = useState(false);
  const agent = useProviderMetadata(provider)?.label ?? provider;
  const taken = selectionState(candidates, left);
  const count = candidates.filter(({ key }) => !left.has(key)).length;
  const toggleAll = (): void =>
    // Ticking an agent brings all its conversations back, whatever was left out of them.
    onToggle(
      taken === "indeterminate" ? candidates.filter(({ key }) => left.has(key)) : candidates,
    );
  return (
    <li>
      <div className="flex min-h-11 items-center gap-3 pr-3 pl-5 phone:pl-4">
        <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3">
          <Checkbox
            checked={taken === "indeterminate" ? taken : !taken}
            onCheckedChange={toggleAll}
          />
          <ProviderIcon providerId={provider} alt="" className="size-4 shrink-0 rounded-sm" />
          <span className="min-w-0 truncate text-[13px] font-medium">{agent}</span>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {taken === false
              ? candidates.length
              : t("conversation.import.progress", "{{completed}} of {{total}}", {
                  completed: count,
                  total: candidates.length,
                })}
          </span>
        </label>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-muted-foreground phone:h-11"
          aria-expanded={open}
          aria-label={t("conversation.import.chooseFrom", "Choose {{agent}} conversations", {
            agent,
          })}
          onClick={() => setOpen((shown) => !shown)}
        >
          {t("conversation.import.choose", "Choose")}
          <ChevronDown
            className={cn("size-3.5 transition-transform duration-150", open && "rotate-180")}
            aria-hidden
          />
        </Button>
      </div>
      {open ? (
        <Virtuoso
          data={candidates}
          computeItemKey={(_, { key }) => key}
          // Half a row more says that the list goes on.
          style={{ height: `calc(${Math.min(candidates.length, 4.5)} * var(--import-row))` }}
          className="border-t border-border/60 [--import-row:3rem] phone:[--import-row:3.5rem]"
          itemContent={(_, candidate) => (
            <ImportConversationRow
              candidate={candidate}
              selected={!left.has(candidate.key)}
              busy={false}
              showBranch
              onToggle={(toggled) => onToggle([toggled])}
            />
          )}
        />
      ) : null}
    </li>
  );
}
