import { memo, useCallback, useMemo, type ReactElement } from "react";
import { ChevronDown } from "lucide-react";
import type { SubagentRun } from "@/api/generated";
import { useInPhoneSheet } from "@/components/PhoneSheet";
import {
  AdaptivePopover,
  AdaptivePopoverContent,
  AdaptivePopoverTrigger,
} from "@/components/PhoneSheetMenu";
import {
  ELAPSED_CLOCK_CLASS,
  SubagentBackgroundTag,
} from "@/components/subagents/SubagentCardParts";
import { SubagentStatusGlyph } from "@/components/subagents/SubagentStatusGlyph";
import { useNow } from "@/hooks/useNow";
import { formatElapsed } from "@/lib/format-elapsed";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { subagentView } from "@/lib/subagents/subagent-presentation";
import { cn } from "@/lib/utils";
import { STACK_ROW_BUTTON_CLASS, StackList } from "./ComposerStack";
import {
  AGENT_ROW_MODEL_CLASS,
  RunningAgentRow,
  areDisplayedRunFieldsEqual,
} from "./RunningAgentRow";

interface StartedRange {
  earliestMs: number;
  latestMs: number;
}

interface OverflowSummary {
  tasks: string;
  backgroundCount: number;
  allBackground: boolean;
  models: readonly string[];
  allModelsRequested: boolean;
  startedRange: StartedRange | null;
}

function summarizeOverflow(runs: readonly SubagentRun[], t: UiTranslator): OverflowSummary {
  const tasks: string[] = [];
  const modelSet = new Set<string>();
  let backgroundCount = 0;
  let allModelsRequested = true;
  let startedRange: StartedRange | null = null;

  for (const run of runs) {
    const view = subagentView(run, undefined, t);
    tasks.push(view.description ?? view.title);
    if (view.background) backgroundCount += 1;
    if (view.model) {
      modelSet.add(view.model);
      if (!view.modelRequested) allModelsRequested = false;
    }
    if (view.startedAtMs != null) {
      startedRange =
        startedRange == null
          ? { earliestMs: view.startedAtMs, latestMs: view.startedAtMs }
          : {
              earliestMs: Math.min(startedRange.earliestMs, view.startedAtMs),
              latestMs: Math.max(startedRange.latestMs, view.startedAtMs),
            };
    }
  }

  return {
    tasks: tasks.join(" · "),
    backgroundCount,
    allBackground: backgroundCount === runs.length,
    models: Array.from(modelSet),
    allModelsRequested,
    startedRange,
  };
}

function overflowLabels(
  count: number,
  partial: boolean,
  t: UiTranslator,
  language: string,
): { primaryLabel: string; actionLabel: string; heading: string } {
  if (partial) {
    return {
      primaryLabel: t("conversation.composer.runningAgents.moreAgents", {
        count,
        defaultValue_one: "+{{count}} more",
        defaultValue_other: "+{{count}} more",
      }),
      actionLabel: t("conversation.composer.runningAgents.showMoreAgents", {
        count,
        defaultValue_one: "Show {{count}} other running agent",
        defaultValue_other: "Show {{count}} other running agents",
      }),
      heading: t("conversation.composer.runningAgents.otherRunningAgents", {
        count,
        defaultValue_one: "{{count}} other running agent",
        defaultValue_other: "{{count}} other running agents",
      }),
    };
  }
  return {
    primaryLabel: t("conversation.composer.runningAgents.agentCount", {
      count,
      defaultValue_one: "{{count}} agent",
      defaultValue_other: "{{count}} agents",
    }),
    actionLabel: t("conversation.composer.runningAgents.showAllAgents", {
      count,
      defaultValue_one: "Show {{count}} running agent",
      defaultValue_other: "Show {{count}} running agents",
    }),
    heading: `${t("conversation.composer.runningAgents.runningAgents", "Running agents")} · ${count.toLocaleString(language)}`,
  };
}

/**
 * Live elapsed span across a group of running agents (shortest–longest when
 * they differ, a single clock otherwise). Isolated so the 1 s tick only
 * re-renders this text.
 */
const OverflowElapsedClock = memo(function OverflowElapsedClock({
  startedRange,
}: {
  startedRange: StartedRange | null;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const now = useNow(startedRange != null, 1_000, startedRange?.earliestMs ?? null);
  if (startedRange == null) return null;
  const minText = formatElapsed(now - startedRange.latestMs);
  const maxText = formatElapsed(now - startedRange.earliestMs);
  const label = minText === maxText ? maxText : `${minText}–${maxText}`;
  return (
    <span
      className={ELAPSED_CLOCK_CLASS}
      title={t("conversation.subagentCardParts.runningFor", "Running for")}
    >
      {label}
    </span>
  );
});

interface RunningAgentsOverflowRowProps {
  runs: readonly SubagentRun[];
  partial: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reveal: (toolUseId: string) => boolean;
}

function areOverflowPropsEqual(
  prev: RunningAgentsOverflowRowProps,
  next: RunningAgentsOverflowRowProps,
): boolean {
  if (
    prev.partial !== next.partial ||
    prev.open !== next.open ||
    prev.onOpenChange !== next.onOpenChange ||
    prev.reveal !== next.reveal ||
    prev.runs.length !== next.runs.length
  ) {
    return false;
  }
  for (let i = 0; i < prev.runs.length; i += 1) {
    if (!areDisplayedRunFieldsEqual(prev.runs[i], next.runs[i])) return false;
  }
  return true;
}

/**
 * One condensed row summarizing multiple running agents. Clicking opens a
 * desktop popover or phone bottom sheet listing every summarized agent so any
 * of them can still be jumped to in the conversation.
 */
export const RunningAgentsOverflowRow = memo(function RunningAgentsOverflowRow({
  runs,
  partial,
  open,
  onOpenChange,
  reveal,
}: RunningAgentsOverflowRowProps): ReactElement {
  const { t, i18n } = useUiTranslation();
  const summary = useMemo(() => summarizeOverflow(runs, t), [runs, t]);
  const { primaryLabel, actionLabel, heading } = overflowLabels(
    runs.length,
    partial,
    t,
    i18n.language,
  );
  const close = useCallback(() => onOpenChange(false), [onOpenChange]);

  return (
    <li>
      <AdaptivePopover open={open} onOpenChange={onOpenChange}>
        <AdaptivePopoverTrigger asChild>
          <button
            type="button"
            data-composer-running-agents-overflow
            aria-label={actionLabel}
            title={actionLabel}
            className={STACK_ROW_BUTTON_CLASS}
          >
            <SubagentStatusGlyph status="running" />
            <span className="shrink-0 text-[12.5px] font-medium text-foreground tabular-nums">
              {primaryLabel}
            </span>
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {summary.tasks}
            </span>
            <OverflowMeta summary={summary} />
            <OverflowElapsedClock startedRange={summary.startedRange} />
            <ChevronDown
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform",
                open && "rotate-180",
              )}
              aria-hidden
            />
          </button>
        </AdaptivePopoverTrigger>
        <AdaptivePopoverContent
          side="top"
          align="start"
          sideOffset={6}
          aria-label={heading}
          sheetTitle={heading}
          sheetTitleVisible
          sheetRows
          sheetClassName="[&_button]:min-h-11 [&_button]:bg-transparent [&_button]:hover:bg-accent"
          className="flex max-h-[min(20rem,var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width) max-w-full flex-col overflow-hidden p-1.5"
        >
          <OverflowAgentList runs={runs} heading={heading} reveal={reveal} onSelect={close} />
        </AdaptivePopoverContent>
      </AdaptivePopover>
    </li>
  );
}, areOverflowPropsEqual);

const OverflowMeta = memo(function OverflowMeta({
  summary,
}: {
  summary: OverflowSummary;
}): ReactElement {
  const { t } = useUiTranslation();
  const modelMeta =
    summary.models.length === 1
      ? {
          text: summary.models[0],
          title: summary.allModelsRequested
            ? t("conversation.subagentCardParts.requestedModel", "Requested model {{model}}", {
                model: summary.models[0],
              })
            : t("conversation.subagentCardParts.model", "Model {{model}}", {
                model: summary.models[0],
              }),
        }
      : summary.models.length > 1
        ? {
            text: t("conversation.composer.runningAgents.modelCount", {
              count: summary.models.length,
              defaultValue_one: "{{count}} model",
              defaultValue_other: "{{count}} models",
            }),
            title: summary.models.join(", "),
          }
        : null;

  return (
    <>
      {summary.backgroundCount > 0 && (
        <SubagentBackgroundTag className="shrink-0 text-muted-foreground tabular-nums">
          {summary.allBackground
            ? undefined
            : t("conversation.composer.runningAgents.backgroundCount", {
                count: summary.backgroundCount,
                defaultValue_one: "{{count}} background",
                defaultValue_other: "{{count}} background",
              })}
        </SubagentBackgroundTag>
      )}
      {modelMeta && (
        <span
          className={cn(AGENT_ROW_MODEL_CLASS, "truncate font-mono tabular-nums")}
          title={modelMeta.title}
        >
          {modelMeta.text}
        </span>
      )}
    </>
  );
});

const OverflowAgentList = memo(function OverflowAgentList({
  runs,
  heading,
  reveal,
  onSelect,
}: {
  runs: readonly SubagentRun[];
  heading: string;
  reveal: (toolUseId: string) => boolean;
  onSelect: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const inSheet = useInPhoneSheet();

  return (
    <div className="@container flex min-h-0 flex-1 flex-col gap-1">
      {inSheet ? (
        <p className="px-2 pb-1 text-xs text-muted-foreground">
          {t(
            "conversation.composer.runningAgents.tapOneToFindItInThe",
            "Tap one to find it in the conversation",
          )}
        </p>
      ) : (
        <div className="flex min-w-0 shrink-0 items-center justify-between gap-2 px-1.5 pt-0.5 pb-1 text-[11px] text-muted-foreground">
          <span className="shrink-0 font-medium text-foreground/85">{heading}</span>
          <span className="truncate">
            {t(
              "conversation.composer.runningAgents.clickOneToFindItInThe",
              "Click one to find it in the conversation",
            )}
          </span>
        </div>
      )}
      <StackList
        className={cn(
          !inSheet &&
            "min-h-0 flex-1 overflow-y-auto [&_button]:bg-transparent [&_button]:hover:bg-accent",
        )}
      >
        {runs.map((run) => (
          <RunningAgentRow key={run.toolUseId} run={run} reveal={reveal} onSelect={onSelect} />
        ))}
      </StackList>
    </div>
  );
});
