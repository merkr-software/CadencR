import { memo, useMemo, type ReactElement } from "react";
import { toast } from "@/lib/toast";
import type { SubagentRun } from "@/api/generated";
import {
  ElapsedClock,
  SubagentBackgroundTag,
  SubagentIdentity,
  SubagentModelLabel,
} from "@/components/subagents/SubagentCardParts";
import { translateUi, useUiTranslation } from "@/lib/i18n/ui";
import { subagentView } from "@/lib/subagents/subagent-presentation";
import { STACK_ROW_BUTTON_CLASS } from "./ComposerStack";

/** Shared container-query column classes for the model slot on running-agent rows. */
export const AGENT_ROW_MODEL_CLASS =
  "hidden max-w-[8rem] shrink-0 text-[11px] text-muted-foreground @[32rem]:inline";

/**
 * Compare only the fields that running-agent composer rows actually render,
 * so 1 Hz token/tool-count telemetry pushes never re-render unchanged rows.
 */
export function areDisplayedRunFieldsEqual(a: SubagentRun, b: SubagentRun): boolean {
  if (a === b) return true;
  return (
    a.toolUseId === b.toolUseId &&
    a.status === b.status &&
    a.statusReason === b.statusReason &&
    a.agentName === b.agentName &&
    a.agentType === b.agentType &&
    a.description === b.description &&
    a.background === b.background &&
    a.model === b.model &&
    a.modelResolved === b.modelResolved &&
    a.startedAt === b.startedAt &&
    a.endedAt === b.endedAt &&
    a.durationMs === b.durationMs
  );
}

interface RunningAgentRowProps {
  run: SubagentRun;
  reveal: (toolUseId: string) => boolean;
  onSelect?: () => void;
}

export const RunningAgentRow = memo(
  function RunningAgentRow({ run, reveal, onSelect }: RunningAgentRowProps): ReactElement {
    const { t } = useUiTranslation();
    const view = useMemo(() => subagentView(run, undefined, t), [run, t]);
    const show = (): void => {
      onSelect?.();
      if (!reveal(run.toolUseId))
        toast.info(
          translateUi(
            "conversation.composer.runningAgents.cardNotLoaded",
            "That agent's card is not in the loaded conversation yet.",
          ),
        );
    };
    return (
      <li>
        <button
          type="button"
          onClick={show}
          title={t(
            "conversation.composer.runningAgents.showItInTheConversation",
            "Show it in the conversation",
          )}
          aria-label={t(
            "conversation.composer.runningAgents.showAgent",
            "Show {{agent}} in the conversation",
            { agent: view.description ? `${view.title}: ${view.description}` : view.title },
          )}
          className={STACK_ROW_BUTTON_CLASS}
        >
          <SubagentIdentity view={view} />
          {view.background && <SubagentBackgroundTag className="shrink-0 text-muted-foreground" />}
          <SubagentModelLabel view={view} className={AGENT_ROW_MODEL_CLASS} />
          <ElapsedClock view={view} />
        </button>
      </li>
    );
  },
  (prev, next) =>
    prev.reveal === next.reveal &&
    prev.onSelect === next.onSelect &&
    areDisplayedRunFieldsEqual(prev.run, next.run),
);
