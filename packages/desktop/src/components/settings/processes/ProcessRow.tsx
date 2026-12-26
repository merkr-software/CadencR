import { memo, type ReactElement } from "react";
import type { FeatureResources, ProcessResources } from "@/api/generated";
import { ProcessName } from "@/components/ProcessName";
import { seriesColor } from "@/components/usage/usage-chart-palette";
import { formatPercent } from "@/lib/format-number";
import { useUiTranslation } from "@/lib/i18n/ui";
import { formatMemory, type ProcessSort, type Usage } from "@/lib/process-usage";
import { cn } from "@/lib/utils";
import { ConversationLink } from "./ConversationLink";
import { ProgramIcon } from "@/components/ProgramIcon";

export const CELL = "py-1.5 pl-4 first:pl-5 last:pr-5 phone:first:pl-4 phone:last:pr-4";
export const FIGURE = "text-right whitespace-nowrap";

/** In percent of the scale: below it a bar is a stray pixel. */
const SMALLEST_BAR = 5;

const CPU_COLOR = seriesColor(0);
const MEMORY_COLOR = seriesColor(1);

/**
 * `grouped` rows sit under their conversation's own row, their icon under its
 * badge (on a phone, under its chevron). The others name the conversation.
 */
export function ProcessRow({
  process,
  conversation,
  grouped = false,
  sort,
  scale,
  phone,
}: {
  process: ProcessResources;
  conversation: FeatureResources;
  grouped?: boolean;
  sort: ProcessSort;
  scale: Usage;
  phone: boolean;
}): ReactElement {
  const link = !grouped && (
    <ConversationLink
      featureId={conversation.feature_id}
      projectId={conversation.project_id}
      title={conversation.title}
      projectName={conversation.project_name}
      className="text-muted-foreground phone:[--hit-bottom:-6px] phone:[--hit-top:calc(100%-38px)]"
    />
  );
  return (
    <tr>
      <th
        scope="row"
        className={cn(CELL, "text-left font-normal", grouped && "first:pl-10 phone:first:pl-3.5")}
      >
        <div className={cn("flex items-center gap-1.5", grouped && "phone:gap-3.5")}>
          <ProgramIcon
            name={process.name}
            source={process.source}
            runtimeProvider={conversation.runtime_provider}
          />
          <div className="flex min-w-0 items-baseline">
            <ProcessName name={process.name} source={process.source} />
          </div>
        </div>
        {phone && link}
      </th>
      {!phone && link && <td className={CELL}>{link}</td>}
      {!phone && <td className={cn(CELL, FIGURE, "text-muted-foreground")}>{process.pid}</td>}
      <Figures usage={process} sort={sort} scale={scale} />
    </tr>
  );
}

/**
 * With `sort`, the figure the table is not sorted by steps back, and so does an
 * idle CPU. With `scale`, each figure has its bar.
 */
export function Figures({
  usage,
  sort,
  scale,
}: {
  usage: Usage;
  sort?: ProcessSort;
  scale?: Usage;
}): ReactElement {
  const { t, i18n } = useUiTranslation();
  return (
    <>
      <Figure
        text={formatPercent(usage.cpu_percent / 100, i18n.language)}
        muted={sort === "memory" || Math.round(usage.cpu_percent) === 0}
        color={CPU_COLOR}
        bar={scale && percent(usage.cpu_percent, scale.cpu_percent)}
        className="min-w-11"
      />
      <Figure
        text={formatMemory(usage.memory_bytes, t)}
        muted={sort === "cpu"}
        color={MEMORY_COLOR}
        bar={scale && percent(usage.memory_bytes, scale.memory_bytes)}
        className="min-w-14"
      />
    </>
  );
}

function percent(value: number, scale: number): number {
  return Math.round((value / scale) * 100);
}

/**
 * The bar repeats the figure beside it, for the eye only. `className` gives the
 * figures of a column one width, so that their bars start and end together.
 * Memoized on what it shows: most processes are idle from one measure to the next.
 */
const Figure = memo(function Figure({
  text,
  muted,
  color,
  bar,
  className,
}: {
  text: string;
  muted: boolean;
  color: string;
  bar?: number;
  className: string;
}): ReactElement {
  return (
    <td className={cn(CELL, FIGURE, muted && "text-muted-foreground")}>
      <div className="flex items-center justify-end gap-2 phone:flex-col-reverse phone:items-stretch phone:gap-1">
        {bar !== undefined && (
          <span aria-hidden className="h-1.5 min-w-0 flex-1 phone:h-1 phone:flex-none">
            {bar >= SMALLEST_BAR && (
              <span
                className="block h-full rounded-full phone:ml-auto"
                style={{ backgroundColor: color, width: `${bar}%` }}
              />
            )}
          </span>
        )}
        <span className={className}>{text}</span>
      </div>
    </td>
  );
});

export function ProcessCount({ count }: { count: number }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <span className="shrink-0 font-normal text-muted-foreground">
      {t("system.processes.count", "{{count}} processes", {
        count,
        defaultValue_one: "{{count}} process",
      })}
    </span>
  );
}
