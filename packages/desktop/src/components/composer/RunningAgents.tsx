import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { memo, useMemo, useState, type ReactElement } from "react";
import { AgentIcon } from "@/components/AgentIcon";
import type { SubagentRun } from "@/api/generated";
import { useSubagentCards } from "@/components/agent-session/subagent-reveal";
import { useHomeBeside } from "@/components/home/home-beside";
import { useRunningSubagents } from "@/hooks/useFeatureSubagents";
import { useIsMobile } from "@/hooks/useIsMobile";
import { subagentView } from "@/lib/subagents/subagent-presentation";
import { useComposerContext } from "./ComposerContext";
import { StackList, StackSection } from "./ComposerStack";
import { RunningAgentRow } from "./RunningAgentRow";
import { RunningAgentsOverflowRow } from "./RunningAgentsOverflow";
import { useSectionFold } from "./stack-fold";
import { useSettledOffScreen } from "./useSettledOffScreen";

/** Desktop caps at 3 rows (up to 3 agents, or 2 agents + 1 summary row); phone caps at 1 row. */
const DESKTOP_MAX_ROWS = 3;
const MOBILE_MAX_ROWS = 1;
const EMPTY_RUNS: readonly SubagentRun[] = [];

/**
 * The sub-agents at work in this conversation whose cards are out of view, so
 * what is running reads at a glance without scrolling the transcript; an
 * agent whose card shows on screen is left out, it already reads there. An
 * agent joins the list only once its card has stayed out of view for a
 * moment: the list's height moves the transcript, so it must not follow
 * every frame a card dips out. A row scrolls the transcript to that agent's
 * card; nothing else happens from here.
 */
const RunningAgentsSection = memo(function RunningAgentsSection(): ReactElement | null {
  const { t } = useUiTranslation();
  const isMobile = useIsMobile();
  const { featureId, sessionId } = useComposerContext();
  const runs = useRunningSubagents(featureId, sessionId);
  const { onScreen, reveal } = useSubagentCards();
  const [overflowOpen, setOverflowOpen] = useState(false);
  const offScreenIds = useMemo(
    () => runs.map((run) => run.toolUseId).filter((id) => !onScreen.has(id)),
    [onScreen, runs],
  );
  // Listed once out of view for a moment, dropped at once (see the hook).
  const listed = useSettledOffScreen(offScreenIds);
  const offScreen = useMemo(() => runs.filter((run) => listed.has(run.toolUseId)), [listed, runs]);
  const maxRows = isMobile ? MOBILE_MAX_ROWS : DESKTOP_MAX_ROWS;
  const { visibleRuns, overflowRuns } = useMemo(() => {
    if (offScreen.length <= maxRows) {
      return { visibleRuns: offScreen, overflowRuns: EMPTY_RUNS };
    }
    const splitAt = maxRows - 1;
    return {
      visibleRuns: offScreen.slice(0, splitAt),
      overflowRuns: offScreen.slice(splitAt),
    };
  }, [maxRows, offScreen]);
  // Counted in the fold while any agent runs, listed or not: were its place
  // to come and go with the cards on screen, the fold would change the
  // transcript's height, which changes the cards on screen…
  const fold = useSectionFold(runs.length > 0, false);
  // Only formatted while folded: StackSection ignores `summary` when unfolded.
  const summary = useMemo(
    () => (fold.folded ? agentsSummary(offScreen, t) : undefined),
    [fold.folded, offScreen, t],
  );
  if (offScreen.length === 0) return null;
  const popoverOpen = overflowOpen && overflowRuns.length > 0;
  return (
    <StackSection
      tone="agents"
      label={t("conversation.composer.runningAgents.runningAgents", "Running agents")}
      data-composer-running-agents
      icon={<AgentIcon />}
      title={t("conversation.composer.runningAgents.runningAgents", "Running agents")}
      count={offScreen.length}
      hint={
        visibleRuns.length > 0
          ? t(
              "conversation.composer.runningAgents.clickOneToFindItInThe",
              "Click one to find it in the conversation",
            )
          : undefined
      }
      summary={summary}
      fold={fold}
      pinned={popoverOpen}
    >
      <StackList>
        {visibleRuns.map((run) => (
          <RunningAgentRow key={run.toolUseId} run={run} reveal={reveal} />
        ))}
        {overflowRuns.length > 0 && (
          <RunningAgentsOverflowRow
            runs={overflowRuns}
            partial={visibleRuns.length > 0}
            open={popoverOpen}
            onOpenChange={setOverflowOpen}
            reveal={reveal}
          />
        )}
      </StackList>
    </StackSection>
  );
});

/** `RunningAgentsSection`, unless Home lists the same agents right beside. */
export function RunningAgents(): ReactElement | null {
  return useHomeBeside().has("agents") ? null : <RunningAgentsSection />;
}

function agentsSummary(runs: readonly SubagentRun[], t: UiTranslator): string {
  const views = runs.map((run) => subagentView(run, undefined, t));
  const [first] = views;
  if (views.length === 1 && first.description) return `${first.title}: ${first.description}`;
  // Several agents often share a name (general-purpose): their tasks tell them apart.
  return views.map((view) => view.description ?? view.title).join(", ");
}
