import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Loader2, RefreshCw } from "lucide-react";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { SettingsGroup } from "@/components/settings/SettingsGroup";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useImportSources, type ImportSources } from "@/hooks/useImportSources";
import { apiErrorMessage } from "@/lib/api-errors";
import { navigateToConversation } from "@/lib/conversation-route";
import { useUiTranslation } from "@/lib/i18n/ui";
import {
  importKey,
  isImportable,
  toggleCandidates,
  type ImportCandidate,
} from "@/lib/imports/import-candidates";
import { startImportRun } from "@/lib/imports/import-runner";
import { isRunActive, useImportRun, type ImportRun } from "@/stores/import-run-store";
import { ImportPicker } from "./ImportPicker";
import { ImportRunStatus } from "./ImportRunStatus";
import { ImportSourceGrid } from "./ImportSourceGrid";

interface ProjectImportPageProps {
  projectId: number;
  /** Off while the page stays mounted behind another one. */
  visible: boolean;
  /** Closes the project settings, once a conversation is opened. */
  onClose: () => void;
}

/** A project's "Conversations" page: what each agent kept for it, to import in one go. */
export function ProjectImportPage({
  projectId,
  visible,
  onClose,
}: ProjectImportPageProps): ReactElement {
  const { t } = useUiTranslation();
  const client = useQueryClient();
  const navigate = useNavigate();
  const sources = useImportSources(projectId);
  const run = useImportRun(projectId, visible);
  const [provider, setProvider] = useState<string | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set<string>());
  const busy = useMemo(() => busyKeys(run), [run]);
  // Gone from the list, or imported since: no longer part of the selection.
  const picked = useMemo(
    () =>
      sources.candidates.filter(
        (one) => isImportable(one) && selected.has(one.key) && !busy.has(one.key),
      ),
    [sources.candidates, selected, busy],
  );
  const toggle = useCallback((candidates: readonly ImportCandidate[]): void => {
    setSelected((previous) => toggleCandidates(previous, candidates));
  }, []);
  const statusRef = useRunFocus(run, visible);

  function startImport(): void {
    startImportRun(client, projectId, picked);
    setSelected(new Set());
  }
  const open = useCallback(
    (featureId: number): void => {
      onClose();
      navigateToConversation(navigate, projectId, featureId, { featureKnown: true });
    },
    [navigate, onClose, projectId],
  );

  return (
    <>
      {run ? (
        <div ref={statusRef} tabIndex={-1} className="scroll-mt-6 rounded-xl outline-none">
          <SettingsCard>
            <ImportRunStatus projectId={projectId} run={run} onOpen={open} />
          </SettingsCard>
        </div>
      ) : null}
      <AgentsGroup sources={sources} active={provider} onPick={setProvider} />
      {sources.sources.some(({ state }) => state === "ready" || state === "loading") ? (
        <ImportPicker
          sources={sources}
          provider={provider}
          onClearProvider={() => setProvider(null)}
          picked={picked}
          selected={selected}
          busy={busy}
          onToggle={toggle}
          onImport={startImport}
          isImporting={isRunActive(run)}
        />
      ) : null}
      {sources.sources.length === 0 && !sources.isLoading && !sources.error ? (
        <p className="text-sm text-muted-foreground">
          {t("conversation.import.noAgents", "No agent is installed yet.")}
        </p>
      ) : null}
    </>
  );
}

function busyKeys(run: ImportRun | undefined): ReadonlySet<string> {
  return new Set(
    (run?.jobs ?? [])
      .filter((job) => job.phase === "running")
      .flatMap((job) => job.sessions.map(({ id }) => importKey(job.provider, id))),
  );
}

/**
 * Import sits at the foot of a long list and its progress at the top of the
 * page: a run that starts here takes the focus there, which scrolls to it.
 */
function useRunFocus(run: ImportRun | undefined, visible: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const seenRunId = useRef(run?.id);
  useEffect(() => {
    if (run?.id === seenRunId.current) return;
    seenRunId.current = run?.id;
    if (run && visible) ref.current?.focus();
  }, [run, visible]);
  return ref;
}

function AgentsGroup({
  sources: { sources, isLoading, error, isRefreshing, refresh, retry },
  active,
  onPick,
}: {
  sources: ImportSources;
  active: string | null;
  onPick: (provider: string | null) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <SettingsGroup
      title={t("conversation.import.agents", "Agents")}
      description={
        sources.length > 0
          ? t("conversation.import.agentsHint", "Pick an agent to see only its conversations.")
          : undefined
      }
      action={
        <div className="flex items-center gap-1">
          {active === null ? null : (
            <Button
              variant="ghost"
              size="xs"
              className="text-muted-foreground phone:-ml-1 phone:h-11"
              onClick={() => onPick(null)}
            >
              {t("conversation.import.showAllAgents", "Show all agents")}
            </Button>
          )}
          <Button
            variant="ghost"
            size="xs"
            className="text-muted-foreground phone:-ml-1 phone:h-11"
            disabled={isRefreshing}
            onClick={refresh}
          >
            {isRefreshing ? (
              <Loader2 className="animate-spin" aria-hidden />
            ) : (
              <RefreshCw aria-hidden />
            )}
            {t("conversation.import.refresh", "Refresh")}
          </Button>
        </div>
      }
    >
      {isLoading ? (
        <div role="status" className="space-y-2 p-4">
          <span className="sr-only">
            {t("conversation.import.looking", "Looking for conversations…")}
          </span>
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      ) : error ? (
        <div role="alert" className="flex items-center gap-3 px-5 py-3 phone:px-4">
          <p className="min-w-0 flex-1 text-xs break-words text-destructive">
            {t("conversation.import.agentsFailed", "Couldn't list the agents: {{error}}", {
              error: apiErrorMessage(error, t("common.unknownError", "Unknown error")),
            })}
          </p>
          <Button variant="raised" size="sm" className="phone:h-11" onClick={refresh}>
            {t("conversation.import.retry", "Retry")}
          </Button>
        </div>
      ) : (
        <ImportSourceGrid sources={sources} active={active} onPick={onPick} onRetry={retry} />
      )}
    </SettingsGroup>
  );
}
