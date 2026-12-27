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
import { FoldButton } from "./FoldButton";
import { CELL, FIGURE, Figures, ProcessCount, ProcessRow } from "./ProcessRow";

export interface ProcessTableState {
  view: "conversation" | "flat";
  sort: ProcessSort;
  /** Conversations folded to their total. */
  collapsed: ReadonlySet<number>;
}

export function ProcessTable({
  conversations,
  state: { view, sort, collapsed },
  onChange,
}: {
  conversations: readonly FeatureResources[];
  state: ProcessTableState;
  onChange: (change: Partial<ProcessTableState>) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  // Too narrow for every column: no pid, and the other details go under the name.
  const phone = useIsMobile();
  const flat = view === "flat";
  const groups = flat ? [] : sortedConversations(conversations, sort);
  const scale = usageScale(
    flat
      ? conversations.flatMap((conversation) => conversation.processes)
      : groups.map((group) => group.usage),
  );
  const toggle = (featureId: number): void => {
    const next = new Set(collapsed);
    if (!next.delete(featureId)) next.add(featureId);
    onChange({ collapsed: next });
  };
  const toggleAll = (open: boolean): void =>
    onChange({
      collapsed: new Set(open ? [] : conversations.map((conversation) => conversation.feature_id)),
    });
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
            onSort={() => onChange({ sort: "cpu" })}
            className={cn(flat ? "w-24" : "w-32", "phone:w-[4.5rem]")}
          />
          <SortHeader
            label={t("sidebar.resources.memory", "Memory")}
            active={sort === "memory"}
            onSort={() => onChange({ sort: "memory" })}
            className={cn(flat ? "w-32" : "w-40", "phone:w-[6.5rem]")}
          />
        </tr>
      </thead>
      <tbody className="border-t border-border/50">
        <TotalRow
          processes={conversations.flatMap((conversation) => conversation.processes)}
          open={conversations.some((conversation) => !collapsed.has(conversation.feature_id))}
          onToggle={flat ? undefined : toggleAll}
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
            onToggle={() => toggle(group.conversation.feature_id)}
            sort={sort}
            scale={scale}
            phone={phone}
          />
        ))
      )}
    </table>
  );
}

/** `onToggle` folds or unfolds every conversation at once; the flat list has none to fold. */
function TotalRow({
  processes,
  open,
  onToggle,
  columns,
}: {
  processes: readonly ProcessResources[];
  open: boolean;
  onToggle?: (open: boolean) => void;
  columns: number;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <tr className="font-medium">
      <th scope="row" colSpan={columns} className={cn(CELL, "text-left font-medium")}>
        <div className="flex items-center gap-1 phone:gap-2">
          {onToggle && (
            <FoldButton
              open={open}
              onToggle={() => onToggle(!open)}
              label={
                open
                  ? t("system.processes.collapseAll", "Collapse all conversations")
                  : t("system.processes.expandAll", "Expand all conversations")
              }
            />
          )}
          <div className="flex flex-1 flex-wrap items-baseline justify-between gap-x-3">
            {t("sidebar.resources.total", "Total")}
            <ProcessCount count={processes.length} />
          </div>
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
