import type { ReactElement } from "react";
import { ArrowDown, ChevronsUpDown } from "lucide-react";
import type { FeatureResources, ProcessResources } from "@/api/generated";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useUiTranslation } from "@/lib/i18n/ui";
import {
  sortedConversations,
  sortedProcesses,
  sumUsage,
  usageScale,
  type ProcessSort,
} from "@/lib/process-usage";
import { cn } from "@/lib/utils";
import { ConversationGroup } from "./ConversationGroup";
import { CELL, FIGURE, Figures, ProcessCount, ProcessRow } from "./ProcessRow";

export function ProcessTable({
  conversations,
  flat,
  sort,
  onSort,
  collapsed,
  onToggle,
}: {
  conversations: readonly FeatureResources[];
  /** Every process ranked together, instead of grouped by conversation. */
  flat: boolean;
  sort: ProcessSort;
  onSort: (sort: ProcessSort) => void;
  /** Conversations folded to their total. */
  collapsed: ReadonlySet<number>;
  onToggle: (featureId: number) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  // Too narrow for every column: no pid, and the other details go under the name.
  const phone = useIsMobile();
  const groups = flat ? [] : sortedConversations(conversations, sort);
  const scale = usageScale(
    flat
      ? conversations.flatMap((conversation) => conversation.processes)
      : groups.map((group) => group.usage),
  );
  return (
    <table className="w-full table-fixed border-collapse text-xs tabular-nums">
      <thead>
        <tr className="text-left text-muted-foreground [&>th]:py-2 [&>th]:font-normal">
          <th scope="col" className={cn(CELL, flat && !phone && "w-[33%]")}>
            {t("sidebar.resources.process", "Process")}
          </th>
          {flat && !phone && (
            <th scope="col" className={CELL}>
              {t("system.processes.conversation", "Conversation")}
            </th>
          )}
          {!phone && (
            <th scope="col" className={cn(CELL, FIGURE, "w-16")}>
              {t("system.processes.pid", "PID")}
            </th>
          )}
          <SortHeader
            label={t("sidebar.resources.cpu", "CPU")}
            active={sort === "cpu"}
            onSort={() => onSort("cpu")}
            className={cn(flat ? "w-24" : "w-32", "phone:w-[4.5rem]")}
          />
          <SortHeader
            label={t("sidebar.resources.memory", "Memory")}
            active={sort === "memory"}
            onSort={() => onSort("memory")}
            className={cn(flat ? "w-32" : "w-40", "phone:w-[6.5rem]")}
          />
        </tr>
      </thead>
      <tbody className="border-t border-border/50">
        <TotalRow
          processes={conversations.flatMap((conversation) => conversation.processes)}
          columns={phone ? 1 : flat ? 3 : 2}
        />
      </tbody>
      {flat ? (
        <tbody className="[&>tr]:border-t [&>tr]:border-border/50">
          {sortedProcesses(conversations, sort).map(({ process, conversation }) => (
            <ProcessRow
              key={process.pid}
              process={process}
              conversation={conversation}
              sort={sort}
              scale={scale}
              phone={phone}
            />
          ))}
        </tbody>
      ) : (
        groups.map((group) => (
          <ConversationGroup
            key={group.conversation.feature_id}
            group={group}
            open={!collapsed.has(group.conversation.feature_id)}
            onToggle={() => onToggle(group.conversation.feature_id)}
            sort={sort}
            scale={scale}
            phone={phone}
          />
        ))
      )}
    </table>
  );
}

function TotalRow({
  processes,
  columns,
}: {
  processes: readonly ProcessResources[];
  columns: number;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <tr className="font-medium">
      <th scope="row" colSpan={columns} className={cn(CELL, "text-left font-medium")}>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          {t("sidebar.resources.total", "Total")}
          <ProcessCount count={processes.length} />
        </div>
      </th>
      <Figures usage={sumUsage(processes)} />
    </tr>
  );
}

/** Largest first is the only order worth a click: the lightest processes are never the question. */
function SortHeader({
  label,
  active,
  onSort,
  className,
}: {
  label: string;
  active: boolean;
  onSort: () => void;
  className: string;
}): ReactElement {
  const Glyph = active ? ArrowDown : ChevronsUpDown;
  return (
    <th
      scope="col"
      aria-sort={active ? "descending" : undefined}
      className={cn(CELL, FIGURE, className)}
    >
      <button
        type="button"
        onClick={onSort}
        className={cn(
          "ml-auto flex items-center gap-1 rounded-sm outline-none phone:hit-area hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-control-focus-ring",
          active && "text-foreground",
        )}
      >
        <Glyph aria-hidden className={cn("size-3", !active && "opacity-40")} />
        {label}
      </button>
    </th>
  );
}
