import type { ReactElement } from "react";
import { ProjectBadge } from "@/components/ProjectBadge";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { ConversationUsage, ProcessSort, Usage } from "@/lib/process-usage";
import { cn } from "@/lib/utils";
import { ConversationLink } from "./ConversationLink";
import { FoldButton } from "./FoldButton";
import { CELL, Figures, ProcessCount, ProcessRow } from "./ProcessRow";

/** A conversation and its total, then its processes unless they are folded. */
export function ConversationGroup({
  group: { conversation, usage, processes },
  open,
  onToggle,
  sort,
  scale,
  phone,
}: {
  group: ConversationUsage;
  open: boolean;
  onToggle: () => void;
  sort: ProcessSort;
  scale: Usage;
  phone: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const { title, project_name: projectName } = conversation;
  const count = <ProcessCount count={processes.length} />;
  return (
    <tbody className="border-t border-border/50">
      <tr className="font-medium">
        <th
          scope="rowgroup"
          colSpan={phone ? 1 : 2}
          className={cn(CELL, "py-2 text-left font-medium")}
        >
          <div className="flex items-center gap-1 phone:gap-2">
            <FoldButton
              open={open}
              onToggle={onToggle}
              label={
                open
                  ? t("system.processes.collapse", "Collapse {{title}}", { title })
                  : t("system.processes.expand", "Expand {{title}}", { title })
              }
            />
            <div className="min-w-0 flex-1">
              <ConversationLink
                featureId={conversation.feature_id}
                projectId={conversation.project_id}
                title={title}
                projectName={projectName}
                titleOnly={phone}
                className="phone:[--hit-bottom:-20px] phone:[--hit-top:-8px]"
              />
              {phone && (
                <div className="flex items-center font-normal text-muted-foreground">
                  <ProjectBadge projectId={conversation.project_id} size="xs" className="mr-1.5" />
                  <span className="min-w-0 truncate">{projectName}</span>
                  <span className="shrink-0 whitespace-pre"> · </span>
                  {count}
                </div>
              )}
            </div>
            {!phone && count}
          </div>
        </th>
        <Figures usage={usage} sort={sort} scale={scale} />
      </tr>
      {open &&
        processes.map((process) => (
          <ProcessRow
            key={process.pid}
            process={process}
            conversation={conversation}
            grouped
            sort={sort}
            scale={scale}
            phone={phone}
          />
        ))}
    </tbody>
  );
}
