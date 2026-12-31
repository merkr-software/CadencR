import { useMemo, type ReactElement } from "react";
import { MessageSquareIcon } from "lucide-react";
import { useListFeatureSubagents, type SubagentRun } from "@/api/generated";
import {
  ElapsedClock,
  SubagentIdentity,
  SubagentMetaLine,
  SubagentPrompt,
  SubagentReportBody,
} from "@/components/subagents/SubagentCardParts";
import { Button } from "@/components/ui/button";
import { useUiTranslation } from "@/lib/i18n/ui";
import { subagentActionCount, subagentView } from "@/lib/subagents/subagent-presentation";
import { cn } from "@/lib/utils";
import { useHomeDetail } from "@/stores/home-details-store";
import { HOME_INDENT_CLASS } from "./home-row";
import { HomeDisclosure } from "./HomeDisclosure";
import { HomeMore, HomeReading, HomeSection, type HomeSectionProps } from "./HomeSection";

/** Rows before the rest folds: enough for the ones at work and the last ones done. */
const FOLDED_ROWS = 5;

const NO_RUNS: readonly SubagentRun[] = [];

/** At work first, then the latest started. */
function byRelevance(a: SubagentRun, b: SubagentRun): number {
  return (
    Number(b.status === "running") - Number(a.status === "running") ||
    b.startedAt.localeCompare(a.startedAt)
  );
}

/** The sub-agents the conversation launched: what each does or reported, and where it stands. */
export function HomeAgents({ conversation, navigation }: HomeSectionProps): ReactElement {
  const { t } = useUiTranslation();
  const { featureId, active } = conversation;
  const query = useListFeatureSubagents(featureId, { query: { enabled: active } });
  const [all, toggleAll] = useHomeDetail(featureId, "all-agents");
  const runs = useMemo(() => (query.data ?? NO_RUNS).toSorted(byRelevance), [query.data]);
  return (
    <HomeSection
      id="agents"
      count={query.data && runs.length}
      openLabel={t("workspace.home.showInConversation", "Show the conversation")}
      onOpen={navigation.showAgent}
    >
      <HomeReading
        error={query.error}
        failure={t(
          "conversation.useFeatureSubagents.couldNotLoadSubAgentStatus",
          "Could not load sub-agent status",
        )}
        loading={query.isLoading}
        onRetry={() => void query.refetch()}
      />
      <ul>
        {runs.slice(0, all ? runs.length : FOLDED_ROWS).map((run) => (
          <AgentRow
            key={`${run.sessionId}:${run.toolUseId}`}
            featureId={featureId}
            run={run}
            onShow={() => navigation.showSubagent(run.toolUseId)}
          />
        ))}
      </ul>
      <HomeMore open={all} hidden={runs.length - FOLDED_ROWS} onToggle={toggleAll} />
    </HomeSection>
  );
}

function AgentRow({
  featureId,
  run,
  onShow,
}: {
  featureId: number;
  run: SubagentRun;
  onShow: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const [open, toggle] = useHomeDetail(featureId, `agent:${run.toolUseId}`);
  const view = useMemo(() => subagentView(run, undefined, t), [run, t]);
  return (
    <li data-home-agent={run.status}>
      <HomeDisclosure
        open={open}
        onToggle={toggle}
        summary={
          // The glyph is 14px: centered on the rail.
          <span className="flex min-w-0 flex-1 items-center gap-[9px] pl-px">
            <SubagentIdentity view={view} />
            <ElapsedClock view={view} />
          </span>
        }
      >
        <div className={cn(HOME_INDENT_CLASS, "flex flex-col gap-2 pt-1 pb-3")}>
          <SubagentMetaLine
            view={view}
            actionCount={subagentActionCount(view, { listed: run.actionCount })}
          />
          {view.prompt && <SubagentPrompt prompt={view.prompt} />}
          {view.resultSummary && (
            <div className="max-h-72 overflow-y-auto">
              <SubagentReportBody report={view.resultSummary} />
            </div>
          )}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="-ml-2 self-start text-muted-foreground phone:h-11"
            onClick={onShow}
          >
            <MessageSquareIcon />
            {t("workspace.home.agents.show", "Show in the conversation")}
          </Button>
        </div>
      </HomeDisclosure>
    </li>
  );
}
