import type { ReactElement } from "react";
import { MonitorIcon } from "lucide-react";
import type { Feature } from "@/api/generated";
import { ActivityTime } from "@/components/ActivityTime";
import { FeatureLabelChip } from "@/components/FeatureLabelChip";
import { ProjectBadge } from "@/components/ProjectBadge";
import { useProjectName } from "@/hooks/useProjectColor";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { RowMachine } from "@/lib/row-machine";
import { ATTENTION_LABEL, type Attention } from "@/lib/sidebar-attention";
import { cn } from "@/lib/utils";
import { attentionBandClass, AttentionMark, useAttentionPendingKind } from "./AttentionMark";

/**
 * What to take in first: the conversation's state, as a glyph, a word and the
 * color of the whole band, then its title and where it lives.
 */
export function RowDetailsHeader({
  feature,
  title,
  titleId,
  attention,
  machine,
}: {
  feature: Feature;
  title: string;
  titleId: string | undefined;
  attention: Attention;
  /** Named when it is not this one. */
  machine: RowMachine | undefined;
}): ReactElement {
  // `ATTENTION_LABEL` reads translated getters: re-render on a language change.
  useUiTranslation();
  const { state } = attention;
  const pendingKind = useAttentionPendingKind(attention);
  return (
    <header
      data-row-details-state={state}
      className={cn(
        "flex items-start gap-3 border-b border-border/60 px-3.5 py-3",
        attentionBandClass(state, pendingKind),
      )}
    >
      <AttentionMark state={state} pendingKind={pendingKind} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <h2
          id={titleId}
          className="text-sm leading-5 font-semibold text-pretty break-words text-foreground"
        >
          {title}
        </h2>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 leading-4 text-muted-foreground">
          <span className="font-semibold text-(--tone)">{ATTENTION_LABEL[state]}</span>
          <Project projectId={feature.project_id} />
          {machine && <Machine machine={machine} />}
          {/* Its ink darker than on a row: the band behind it already takes some contrast. */}
          <FeatureLabelChip
            label={feature.label}
            className="max-w-full text-[color-mix(in_oklab,var(--primary)_80%,var(--popover-foreground))]"
          />
          {/* At the far end of its line where the line is sure to hold it. */}
          <ActivityTime
            iso={feature.last_activity_at ?? feature.created_at}
            mode="ago"
            className="whitespace-nowrap tabular-nums @min-[23rem]:ml-auto"
          />
        </div>
      </div>
    </header>
  );
}

function Project({ projectId }: { projectId: number }): ReactElement | null {
  const name = useProjectName(projectId);
  if (!name) return null;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <ProjectBadge projectId={projectId} size="xs" />
      <span className="truncate">{name}</span>
    </span>
  );
}

function Machine({ machine: { name, online } }: { machine: RowMachine }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <span
      className={cn("inline-flex min-w-0 items-center gap-1", !online && "text-(--row-tone-shell)")}
    >
      <MonitorIcon aria-hidden className="size-3 shrink-0" />
      <span className="truncate">
        {online
          ? t("sidebar.machine.runsOn", "Runs on {{name}}", { name })
          : t("sidebar.machine.runsOnOffline", "Runs on {{name}} (offline)", { name })}
      </span>
    </span>
  );
}
