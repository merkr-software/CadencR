import type { ReactElement } from "react";
import { DownloadIcon, FileDiffIcon, GitBranchIcon, GlobeIcon, TerminalIcon } from "lucide-react";
import type { GitStats } from "@/api/generated";
import { AgentIcon } from "@/components/AgentIcon";
import { PortRow } from "@/components/FeaturePortsBadge";
import { NumStat } from "@/components/NumStat";
import { useUiTranslation } from "@/lib/i18n/ui";
import { mostUrgentFirst } from "@/lib/plugin-tabs/indicator-view";
import { hasCodeItems, type RowMetaInput, type RowMetaItems } from "@/lib/sidebar-row-meta";
import { DetailsSection } from "./DetailsSection";
import { CountFact, Fact } from "./Fact";
import { RowDetailsPlugin } from "./RowDetailsPlugin";
import { RowDetailsPrs } from "./RowDetailsPrs";

export interface RowDetailsRailProps extends Pick<
  RowMetaInput,
  "prStatus" | "shellCount" | "browserCount" | "downloadCount" | "ports"
> {
  items: RowMetaItems;
  onOpenPort: (port: number) => void;
  /** Show one of the conversation's pull requests in its Git tab (`null`: the current branch's). */
  onOpenPr?: (prNumber: number | null) => void;
}

function hasActivity(items: RowMetaItems): boolean {
  return items.subagents > 0 || items.activity || items.ports;
}

export function hasRail(items: RowMetaItems): boolean {
  return hasCodeItems(items) || hasActivity(items) || items.indicators.length > 0;
}

/**
 * What surrounds the conversation, always in this order and each kind in its
 * own color, so that the eye goes straight to the one it wants: its code, what
 * it keeps running, then what each plugin says of it, the most urgent first.
 */
export function RowDetailsRail(props: RowDetailsRailProps): ReactElement {
  const { items } = props;
  return (
    <div
      data-row-details-rail
      className="min-w-0 divide-y divide-border/60 border-border/60 bg-foreground/[0.03] @max-[30rem]:border-t @min-[30rem]:border-l"
    >
      {hasCodeItems(items) && <Code {...props} />}
      {hasActivity(items) && <Activity {...props} />}
      {mostUrgentFirst(items.indicators).map((plugin) => (
        <RowDetailsPlugin key={plugin.pluginId} plugin={plugin} />
      ))}
    </div>
  );
}

function Code({ items, prStatus, onOpenPr }: RowDetailsRailProps): ReactElement {
  const { t } = useUiTranslation();
  const { branch, stats, pr } = items;
  return (
    <DetailsSection title={t("sidebar.details.code", "Code")}>
      <ul className="flex flex-col gap-2">
        {branch && (
          <Fact
            icon={<GitBranchIcon />}
            iconClassName="text-(--row-tone-branch)"
            className="font-mono text-[11px] text-foreground"
          >
            {branch}
          </Fact>
        )}
        {stats && <Changes stats={stats} />}
        {pr && <RowDetailsPrs snapshot={prStatus} onOpen={onOpenPr} />}
      </ul>
    </DetailsSection>
  );
}

function Changes({ stats }: { stats: GitStats }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <Fact
      icon={<FileDiffIcon />}
      iconClassName="text-muted-foreground"
      className="flex flex-wrap items-baseline justify-between gap-x-3"
    >
      <NumStat
        additions={stats.insertions}
        deletions={stats.deletions}
        className="text-[13px] font-semibold"
        notice={
          stats.unavailable_line_counts ? t("sidebar.row.partialDiffStats", "Partial") : undefined
        }
      />
      <span className="text-[11px] text-muted-foreground tabular-nums">
        {t("workspace.git.diffHeader.filesChanged", "{{count, number}} files changed", {
          count: stats.files_changed,
          defaultValue_one: "{{count, number}} file changed",
        })}
      </span>
    </Fact>
  );
}

/** Ports first: they are what there is to open. */
function Activity({
  items,
  shellCount,
  browserCount,
  downloadCount,
  ports,
  onOpenPort,
}: RowDetailsRailProps): ReactElement {
  const { t } = useUiTranslation();
  return (
    <DetailsSection title={t("sidebar.details.activity", "Activity")}>
      <ul className="flex flex-col gap-2">
        {ports.map((port) => (
          <li key={`${port.pid}-${port.port}`} className="-mx-2 -my-1">
            <PortRow port={port} stacked onOpen={() => onOpenPort(port.port)} />
          </li>
        ))}
        {items.subagents > 0 && (
          <CountFact
            icon={<AgentIcon />}
            iconClassName="text-(--row-tone-working)"
            count={items.subagents}
            sentence={t("sidebar.row.runningSubagents", "{{count}} sub-agents running", {
              count: items.subagents,
              defaultValue_one: "{{count}} sub-agent running",
            })}
          />
        )}
        {shellCount > 0 && (
          <CountFact
            icon={<TerminalIcon />}
            iconClassName="text-(--row-tone-shell)"
            count={shellCount}
            sentence={t("sidebar.row.shellCommand", "{{count}} shell commands running", {
              count: shellCount,
              defaultValue_one: "{{count}} shell command running",
            })}
          />
        )}
        {browserCount > 0 && (
          <CountFact
            icon={<GlobeIcon />}
            iconClassName="text-(--row-tone-browser)"
            count={browserCount}
            sentence={t("sidebar.row.browserTab", "{{count}} browser tabs open", {
              count: browserCount,
              defaultValue_one: "{{count}} browser tab open",
            })}
          />
        )}
        {downloadCount > 0 && (
          <CountFact
            icon={<DownloadIcon />}
            iconClassName="text-(--row-tone-download)"
            count={downloadCount}
            sentence={t("sidebar.row.browserDownload", "{{count}} browser downloads active", {
              count: downloadCount,
              defaultValue_one: "{{count}} browser download active",
            })}
          />
        )}
      </ul>
    </DetailsSection>
  );
}
