import type { ReactElement, ReactNode } from "react";
import type { FeatureResources } from "@/api/generated";
import { ProcessName } from "@/components/ProcessName";
import { Skeleton } from "@/components/ui/skeleton";
import { useFeatureResources } from "@/hooks/useFeatureResources";
import { apiErrorMessage } from "@/lib/api-errors";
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

const MAX_ROWS = 5;

/**
 * What a conversation's processes use right now: the agent, what it started and
 * its terminals, heaviest first. Mount it only while it shows: it polls.
 */
export function ConversationResources({ featureId }: { featureId: number }): ReactElement {
  const { t } = useUiTranslation();
  const query = useFeatureResources();
  if (query.isError) {
    return (
      <p className="max-w-64 text-[var(--acc-red)]">
        {apiErrorMessage(
          query.error,
          t("sidebar.resources.loadError", "Failed to measure CPU and memory"),
        )}
      </p>
    );
  }
  if (!query.data) {
    return (
      <div
        role="status"
        aria-label={t("sidebar.resources.loading", "Measuring CPU and memory")}
        className="flex flex-col gap-1.5"
      >
        <Skeleton className="h-3 w-full bg-foreground/10" />
        <Skeleton className="h-3 w-2/3 bg-foreground/10" />
      </div>
    );
  }
  const own = query.data.find((entry) => entry.feature_id === featureId);
  if (!own) return <p>{t("sidebar.resources.none", "No running process")}</p>;
  return <ResourceTable own={own} all={query.data} />;
}

function ResourceTable({
  own,
  all,
}: {
  own: FeatureResources;
  all: readonly FeatureResources[];
}): ReactElement {
  const { t } = useUiTranslation();
  const groups = groupProcesses(own.processes);
  const { shown, others } = foldGroups(groups);
  const severalRun = all.length > 1;
  return (
    <table data-conversation-resources className="w-full border-spacing-0 tabular-nums">
      <thead>
        <tr className="text-[10.5px]">
          <th className="p-0 text-left font-normal">{t("sidebar.resources.process", "Process")}</th>
          <th className="p-0 pl-4 text-right font-normal">{t("sidebar.resources.cpu", "CPU")}</th>
          <th className="p-0 pl-4 text-right font-normal">
            {t("sidebar.resources.memory", "Memory")}
          </th>
        </tr>
      </thead>
      <tbody className={cn(severalRun && "[&>tr:last-child>*]:pb-1.5")}>
        {groups.length > 1 && (
          <UsageRow usage={sumUsage(own.processes)} className="font-medium text-foreground">
            {t("sidebar.resources.total", "Total")}
          </UsageRow>
        )}
        {shown.map((group) => (
          <UsageRow key={`${group.source}:${group.name}`} usage={group}>
            <ProcessName name={group.name} source={group.source} count={group.count} />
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
    <tr className={cn("font-normal leading-5", className)}>
      <th scope="row" className="max-w-56 truncate p-0 text-left [font-weight:inherit]">
        {children}
      </th>
      <td className="p-0 pl-4 text-right">
        {formatPercent(usage.cpu_percent / 100, i18n.language)}
      </td>
      <td className="p-0 pl-4 text-right">{formatMemory(usage.memory_bytes, t)}</td>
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
