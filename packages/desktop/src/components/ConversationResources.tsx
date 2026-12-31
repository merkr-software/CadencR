import type { ReactElement, ReactNode } from "react";
import { ChevronRightIcon, CpuIcon, MemoryStickIcon, type LucideIcon } from "lucide-react";
import type { FeatureResources } from "@/api/generated";
import { ProcessName } from "@/components/ProcessName";
import { ProgramIcon } from "@/components/ProgramIcon";
import { Skeleton } from "@/components/ui/skeleton";
import { seriesColor } from "@/components/usage/usage-chart-palette";
import { useFeatureResources } from "@/hooks/useFeatureResources";
import { apiErrorMessage, isUnanswered } from "@/lib/api-errors";
import { formatPercent } from "@/lib/format-number";
import { useUiTranslation } from "@/lib/i18n/ui";
import {
  formatMemory,
  groupProcesses,
  sumUsage,
  type ProcessGroup,
  type Usage,
} from "@/lib/process-usage";
import { cn } from "@/lib/utils";
import { toggleProcesses, useRowDetailsStore } from "@/stores/row-details-store";

const MAX_ROWS = 5;

/**
 * What a conversation's processes use right now (the agent, what it started and
 * its terminals), at the end of the `agent`'s line: the total, which unfolds
 * into each process, heaviest first. Mount it only while it shows: it polls.
 */
export function ConversationResources({
  featureId,
  agent,
}: {
  featureId: number;
  agent: ReactNode;
}): ReactElement {
  const { t } = useUiTranslation();
  const query = useFeatureResources();
  const shown = useRowDetailsStore((state) => state.processesShown);
  // Unanswered: the last figures stay, and the sidebar's footer says why they do.
  const failed = query.isError && !isUnanswered(query.error);
  const own = query.data?.find((entry) => entry.feature_id === featureId);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {agent}
        {failed ? null : own ? (
          <TotalToggle own={own} open={shown} />
        ) : query.data ? (
          <p className="text-muted-foreground">
            {t("sidebar.resources.none", "No running process")}
          </p>
        ) : (
          <div
            role="status"
            aria-label={t("sidebar.resources.loading", "Measuring CPU and memory")}
          >
            <Skeleton className="h-3 w-24 bg-foreground/10" />
          </div>
        )}
      </div>
      {failed && (
        <p className="text-[var(--acc-red)]">
          {apiErrorMessage(
            query.error,
            t("sidebar.resources.loadError", "Failed to measure CPU and memory"),
          )}
        </p>
      )}
      {!failed && own && query.data && shown && <ResourceTable own={own} all={query.data} />}
    </div>
  );
}

/** In the colors the Processes page gives the two figures. */
function TotalToggle({ own, open }: { own: FeatureResources; open: boolean }): ReactElement {
  const { t, i18n } = useUiTranslation();
  const usage = sumUsage(own.processes);
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={toggleProcesses}
      className={cn(
        "-mx-1.5 -my-1 flex items-center gap-2.5 rounded-sm px-1.5 py-1 text-muted-foreground outline-none phone:hit-area",
        "hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring",
      )}
    >
      <Figure icon={CpuIcon} color={seriesColor(0)} name={t("sidebar.resources.cpu", "CPU")}>
        {formatPercent(usage.cpu_percent / 100, i18n.language)}
      </Figure>
      <Figure
        icon={MemoryStickIcon}
        color={seriesColor(1)}
        name={t("sidebar.resources.memory", "Memory")}
      >
        {formatMemory(usage.memory_bytes, t)}
      </Figure>
      <ChevronRightIcon
        aria-hidden
        className={cn("size-3 transition-transform", open && "rotate-90")}
      />
    </button>
  );
}

function Figure({
  icon: Icon,
  color,
  name,
  children,
}: {
  icon: LucideIcon;
  color: string;
  name: string;
  children: ReactNode;
}): ReactElement {
  return (
    <span className="inline-flex items-center gap-1">
      <Icon aria-hidden className="size-3.5" style={{ color }} />
      <span className="sr-only">{name} </span>
      <span className="font-medium text-foreground tabular-nums">{children}</span>
    </span>
  );
}

/** Each process of a conversation, heaviest first, then what all the conversations use. */
export function ResourceTable({
  own,
  all,
}: {
  own: FeatureResources;
  all: readonly FeatureResources[];
}): ReactElement {
  const { t } = useUiTranslation();
  const { shown, others } = foldGroups(groupProcesses(own.processes));
  const severalRun = all.length > 1;
  return (
    <table
      data-conversation-resources
      className="w-full border-spacing-0 text-muted-foreground tabular-nums"
    >
      <thead>
        <tr className="text-[11px]">
          <th className="p-0 text-left font-normal">{t("sidebar.resources.process", "Process")}</th>
          <th className="p-0 pl-4 text-right font-normal">{t("sidebar.resources.cpu", "CPU")}</th>
          <th className="p-0 pl-4 text-right font-normal">
            {t("sidebar.resources.memory", "Memory")}
          </th>
        </tr>
      </thead>
      <tbody className={cn(severalRun && "[&>tr:last-child>*]:pb-1.5")}>
        {shown.map((group) => (
          <UsageRow key={`${group.source}:${group.name}`} usage={group}>
            <ProgramIcon
              name={group.name}
              source={group.source}
              runtimeProvider={own.runtime_provider}
            />
            <span className="flex min-w-0 items-baseline text-foreground/85">
              <ProcessName name={group.name} source={group.source} count={group.count} />
            </span>
          </UsageRow>
        ))}
        {others && (
          <UsageRow usage={others}>
            {t("sidebar.resources.others", "{{count}} others", {
              count: others.count,
              defaultValue_one: "{{count}} other",
            })}
          </UsageRow>
        )}
      </tbody>
      {severalRun && (
        <tfoot>
          <UsageRow
            usage={sumUsage(all.flatMap((entry) => entry.processes))}
            className="[&>*]:border-t [&>*]:border-border [&>*]:pt-1.5"
          >
            {t("sidebar.resources.allConversations", "All conversations")}
          </UsageRow>
        </tfoot>
      )}
    </table>
  );
}

function UsageRow({
  usage,
  className,
  children,
}: {
  usage: Usage;
  className?: string;
  children: ReactNode;
}): ReactElement {
  const { t, i18n } = useUiTranslation();
  return (
    <tr className={cn("leading-5", className)}>
      <th scope="row" className="w-full max-w-0 p-0 text-left font-normal">
        <div className="flex min-w-0 items-center gap-1.5">{children}</div>
      </th>
      <td className="p-0 pl-4 text-right whitespace-nowrap">
        {formatPercent(usage.cpu_percent / 100, i18n.language)}
      </td>
      <td className="p-0 pl-4 text-right whitespace-nowrap">
        {formatMemory(usage.memory_bytes, t)}
      </td>
    </tr>
  );
}

/** The heaviest groups, and the rest added up when they do not all fit. */
export function foldGroups(groups: readonly ProcessGroup[]): {
  shown: readonly ProcessGroup[];
  others: (Usage & { count: number }) | null;
} {
  if (groups.length <= MAX_ROWS) return { shown: groups, others: null };
  const rest = groups.slice(MAX_ROWS - 1);
  return {
    shown: groups.slice(0, MAX_ROWS - 1),
    others: { ...sumUsage(rest), count: rest.reduce((sum, group) => sum + group.count, 0) },
  };
}
