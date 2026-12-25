import { translateUi, useUiTranslation } from "@/lib/i18n/ui";
import type { ReactElement } from "react";
import {
  ArchiveIcon,
  DownloadIcon,
  GitBranchIcon,
  GlobeIcon,
  PinIcon,
  PinOffIcon,
  TerminalIcon,
  TrashIcon,
} from "lucide-react";
import { AgentIcon } from "@/components/AgentIcon";
import type { Feature } from "@/api/generated";
import { Button } from "@/components/ui/button";
import { FeatureIndicatorBadges } from "@/components/FeatureIndicatorBadges";
import { FeatureLabelChip } from "@/components/FeatureLabelChip";
import { FeatureMetaBadge } from "@/components/FeatureMetaBadge";
import { FeaturePortsBadge } from "@/components/FeaturePortsBadge";
import { FeatureLabelEditor } from "@/components/FeatureLabelEditor";
import { FeatureMachineBadge } from "@/components/FeatureMachineBadge";
import { FeaturePrIndicator } from "@/components/PrStatusIndicators";
import { FeatureTodoProgress } from "@/components/FeatureRowSummaryParts";
import { NumStat } from "@/components/NumStat";
import { useSidebarConfigStore } from "@/stores/sidebar-config-store";
import { useShallow } from "zustand/react/shallow";
import type { SidebarConfig } from "@/lib/sidebar-config";
import {
  besideTitle,
  hasActivityItems,
  hasCodeItems,
  rowMetaItems,
  rowMetaOptions,
  rowMetaPart,
  type RowMetaInput,
  type RowMetaItems,
  type RowMetaPart,
} from "@/lib/sidebar-row-meta";
import { branchTail } from "@/lib/thread-prs";
import { cn } from "@/lib/utils";

interface FeatureRowMetaLineProps extends RowMetaInput {
  /** Present while the label is being edited; read-only rows never pass it. */
  labelEditor?: FeatureLabelEditing;
  onOpenPort: (port: number) => void;
  /** Show one of the conversation's pull requests in its Git tab (`null`: the current branch's). */
  onOpenPr?: (prNumber: number | null) => void;
  /** Beside the title (uniform rows): the items join the title line's flow. */
  inline?: boolean;
  /** One part of the details on a line of its own (a fixed row's code or activity line). */
  part?: RowMetaPart;
  /** The machine, the todo progress and the plugin indicators show elsewhere (`RowBeside`, where they never wrap out of sight). */
  omitBeside?: boolean;
}

export interface FeatureLabelEditing {
  draft: string;
  isSaving: boolean;
  onDraftChange: (value: string) => void;
  onSave: (override?: string) => void;
  onCancel: () => void;
}

/**
 * A sidebar feature row's details: label, branch, machine, diff stat, pull-request
 * state, todo progress, plugin indicators and running-activity badges, each one
 * switchable in the display options. Its own line under the title, or (`inline`) items that sit
 * beside the title as far as they fit. Renders nothing when the row has none of
 * them to show, so a bare row stays a single line.
 */
export function FeatureRowMetaLine(props: FeatureRowMetaLineProps): ReactElement | null {
  const show = useSidebarConfigStore(useShallow((state) => rowMetaOptions(state.config)));
  const items = rowMetaItems(show, props);
  return (
    <FeatureRowMetaItems
      {...props}
      items={props.omitBeside ? besideTitle(items) : items}
      labelStyle={show.label}
    />
  );
}

/** The details from items already worked out: a fixed row's lines share one pass for both parts. */
export function FeatureRowMetaItems({
  feature,
  prStatus,
  shellCount,
  browserCount,
  downloadCount,
  ports,
  labelEditor,
  onOpenPort,
  onOpenPr,
  inline = false,
  part,
  items: all,
  labelStyle,
}: FeatureRowMetaLineProps & {
  items: RowMetaItems;
  labelStyle: SidebarConfig["label"];
}): ReactElement | null {
  const items = rowMetaPart(all, part);
  const { branch, model, stats, todos } = items;
  const { t } = useUiTranslation();
  // The label editor belongs with the label, never on the code line.
  const editor = part === "code" ? undefined : labelEditor;
  if (!editor && !hasCodeItems(items) && !hasActivityItems(items)) return null;

  return (
    <div
      data-feature-meta-line
      data-feature-meta-part={part}
      className={
        inline
          ? "contents text-[11px]"
          : cn(
              "flex min-w-0 items-center gap-2 pl-5 text-[11px] leading-tight",
              part && "h-5 shrink-0",
            )
      }
    >
      {items.subagents > 0 && <FeatureSubagentBadge count={items.subagents} />}
      <MetaLineLabel feature={feature} label={items.label} style={labelStyle} editor={editor} />
      {branch && (
        <span
          data-feature-branch
          title={branch}
          className="inline-flex min-w-0 items-center gap-1 text-muted-foreground"
        >
          <GitBranchIcon className="size-3 shrink-0" aria-hidden />
          {/* A line of its own names the branch by its last segment: the
              shared prefix would leave room for nothing else. */}
          <span className="truncate font-mono text-[10.5px]">
            {part ? branchTail(branch) : branch}
          </span>
        </span>
      )}
      {items.machine && <FeatureMachineBadge badge={items.machine} />}
      {model && <MetaLineModel feature={feature} />}
      {stats && (
        <span data-feature-diff className="inline-flex shrink-0">
          <NumStat
            additions={stats.insertions}
            deletions={stats.deletions}
            notice={
              stats.unavailable_line_counts
                ? t("sidebar.row.partialDiffStats", "Partial")
                : undefined
            }
            className="text-[11px] leading-tight"
          />
        </span>
      )}
      {items.pr && <FeaturePrIndicator snapshot={prStatus} onOpen={onOpenPr} />}
      {todos && <FeatureTodoProgress summary={todos} />}
      {items.indicators.length > 0 && <FeatureIndicatorBadges indicators={items.indicators} />}
      {items.activity && (
        <FeatureActivityIndicators
          shellCount={shellCount}
          browserCount={browserCount}
          downloadCount={downloadCount}
        />
      )}
      {items.ports && <FeaturePortsBadge ports={ports} onOpenPort={onOpenPort} />}
    </div>
  );
}

/** The conversation's model, or "Default" when it runs the provider's own. */
function MetaLineModel({ feature }: { feature: Feature }): ReactElement {
  const { t } = useUiTranslation();
  const label = feature.model_session?.trim() || t("sidebar.provider.defaultModel", "Default");
  return (
    <span
      data-feature-model
      title={label}
      className="min-w-0 truncate font-mono text-[10.5px] text-muted-foreground"
    >
      {label}
    </span>
  );
}

/** The label in its chosen style, or its editor while it is being edited. */
function MetaLineLabel({
  feature,
  label,
  style,
  editor,
}: {
  feature: Feature;
  label: string | null | undefined;
  style: SidebarConfig["label"];
  editor: FeatureLabelEditing | undefined;
}): ReactElement | null {
  const { t } = useUiTranslation();
  if (!editor) {
    return style === "dot" ? <FeatureLabelDot label={label} /> : <FeatureLabelChip label={label} />;
  }
  return (
    <FeatureLabelEditor
      value={editor.draft}
      projectId={feature.project_id}
      isSaving={editor.isSaving}
      trigger={
        feature.label ? (
          <FeatureLabelChip label={feature.label} />
        ) : (
          <span className="rounded border border-dashed border-border px-1.5 py-0 font-mono text-[10.5px] leading-4 text-muted-foreground">
            {t("sidebar.projectFeatureRowParts.setLabel", "Set label")}
          </span>
        )
      }
      onChange={editor.onDraftChange}
      onSave={editor.onSave}
      onCancel={editor.onCancel}
    />
  );
}

/** The quiet label style: a dot that names the label on hover. */
function FeatureLabelDot({ label }: { label: string | null | undefined }): ReactElement | null {
  const { t } = useUiTranslation();
  if (!label) return null;
  return (
    <span
      role="img"
      data-feature-label
      aria-label={t("sidebar.row.label", "Label: {{label}}", { label })}
      title={label}
      className="size-1.5 shrink-0 rounded-full bg-primary"
    />
  );
}

/**
 * Both the hover affordance and the context menu name these actions by what the
 * click will do, so the wording lives next to the state it reads.
 */
export function pinActionLabel(isPinned: boolean, t = translateUi): string {
  return isPinned ? t("sidebar.row.unpin", "Unpin") : t("sidebar.row.pin", "Pin");
}

/** Archiving is reversible; a second pass on an archived row deletes it. */
export function archiveActionLabel(isArchived: boolean, t = translateUi): string {
  return isArchived ? t("sidebar.row.delete", "Delete") : t("sidebar.row.archive", "Archive");
}

/**
 * Trailing hover affordances: pin and archive/delete. Rendered inside the row's
 * click target, so both stop propagation rather than navigating.
 */
export function FeatureRowActions({
  featureId,
  isArchived,
  isPinned,
  onTogglePin,
  onArchiveOrDelete,
}: {
  featureId: number;
  isArchived: boolean;
  isPinned: boolean;
  onTogglePin: (featureId: number, pinned: boolean) => void;
  onArchiveOrDelete: (featureId: number) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div className="sidebar-row-actions shrink-0 items-center gap-1">
      {!isArchived && (
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={isPinned}
          className={`size-6 shrink-0 p-0 hover:text-foreground transition-none ${
            isPinned ? "text-foreground" : "text-muted-foreground"
          }`}
          onClick={(e) => {
            e.stopPropagation();
            onTogglePin(featureId, !isPinned);
          }}
        >
          {isPinned ? <PinOffIcon className="size-3.5" /> : <PinIcon className="size-3.5" />}
          <span className="sr-only">{pinActionLabel(isPinned, t)}</span>
        </Button>
      )}
      <Button
        size="sm"
        variant="ghost"
        className="size-6 shrink-0 p-0 text-muted-foreground hover:text-foreground transition-none"
        onClick={(e) => {
          e.stopPropagation();
          onArchiveOrDelete(featureId);
        }}
      >
        {isArchived ? <TrashIcon className="size-3.5" /> : <ArchiveIcon className="size-3.5" />}
        <span className="sr-only">{archiveActionLabel(isArchived, t)}</span>
      </Button>
    </div>
  );
}

function FeatureSubagentBadge({ count }: { count: number }): ReactElement {
  const { t } = useUiTranslation();
  const label = t("sidebar.row.runningSubagents", "{{count}} sub-agents running", {
    count,
    defaultValue_one: "{{count}} sub-agent running",
  });
  return (
    <span data-feature-subagents className="inline-flex shrink-0">
      <FeatureMetaBadge icon={<AgentIcon className="size-3" />} label={label}>
        <span>{count}</span>
      </FeatureMetaBadge>
    </span>
  );
}

function FeatureActivityIndicators({
  shellCount,
  browserCount,
  downloadCount,
}: {
  shellCount: number;
  browserCount: number;
  downloadCount: number;
}): ReactElement | null {
  const { t } = useUiTranslation();
  if (shellCount <= 0 && browserCount <= 0 && downloadCount <= 0) return null;
  return (
    <span data-feature-activity-indicators className="inline-flex shrink-0 items-center gap-1">
      {shellCount > 0 && (
        <FeatureActivityBadge
          kind="shell"
          count={shellCount}
          label={t("sidebar.row.shellCommand", "{{count}} shell commands running", {
            count: shellCount,
            defaultValue_one: "{{count}} shell command running",
          })}
          icon={<TerminalIcon className="size-3" />}
        />
      )}
      {browserCount > 0 && (
        <FeatureActivityBadge
          kind="browser"
          count={browserCount}
          label={t("sidebar.row.browserTab", "{{count}} browser tabs open", {
            count: browserCount,
            defaultValue_one: "{{count}} browser tab open",
          })}
          icon={<GlobeIcon className="size-3" />}
        />
      )}
      {downloadCount > 0 && (
        <FeatureActivityBadge
          kind="download"
          count={downloadCount}
          label={t("sidebar.row.browserDownload", "{{count}} browser downloads active", {
            count: downloadCount,
            defaultValue_one: "{{count}} browser download active",
          })}
          icon={<DownloadIcon className="size-3" />}
        />
      )}
    </span>
  );
}

function FeatureActivityBadge({
  kind,
  count,
  label,
  icon,
}: {
  /** Names the badge for the row CSS (each kind takes its own color in "Increased"). */
  kind: "shell" | "browser" | "download";
  count: number;
  label: string;
  icon: ReactElement;
}): ReactElement {
  return (
    <span data-feature-activity={kind} className="contents">
      <FeatureMetaBadge icon={icon} label={label}>
        <span>{count}</span>
      </FeatureMetaBadge>
    </span>
  );
}
