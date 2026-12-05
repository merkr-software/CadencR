import type { ReactElement } from "react";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  InfoIcon,
  OctagonAlertIcon,
  TrendingDownIcon,
  TrendingUpIcon,
} from "lucide-react";
import { MarkdownCodeBlock } from "@/components/markdown/RichBlocks";
import { Progress } from "@/components/ui/progress";
import { TonePill } from "@/components/generative-ui/TonePill";
import { TONE_PILL, TONE_TEXT, type UiTone } from "@/components/generative-ui/ui-tones";
import type { UiComponentArgs } from "@/components/generative-ui/ui-interaction";
import { cn } from "@/lib/utils";

const HEADING = {
  1: "text-base font-semibold",
  2: "text-sm font-semibold",
  3: "text-sm font-medium",
  4: "text-xs font-medium uppercase tracking-wide text-muted-foreground",
} as const;

export function UiHeading({ props }: UiComponentArgs<"Heading">): ReactElement {
  const level = (props.level ?? 2) as keyof typeof HEADING;
  return (
    <div role="heading" aria-level={level + 2} className={cn("text-foreground", HEADING[level])}>
      {props.text}
    </div>
  );
}

const TEXT_SIZE = { xs: "text-xs", sm: "text-sm", md: "text-base" } as const;
const TEXT_WEIGHT = { normal: "font-normal", medium: "font-medium", semibold: "font-semibold" };

export function UiText({ props }: UiComponentArgs<"Text">): ReactElement {
  return (
    <p
      className={cn(
        "min-w-0 whitespace-pre-wrap break-words",
        TEXT_SIZE[props.size ?? "sm"],
        TEXT_WEIGHT[props.weight ?? "normal"],
        props.tone ? TONE_TEXT[props.tone] : "text-foreground",
        props.mono && "font-mono",
      )}
    >
      {props.text}
    </p>
  );
}

export function UiBadge({ props }: UiComponentArgs<"Badge">): ReactElement {
  return <TonePill tone={props.tone ?? "neutral"}>{props.label}</TonePill>;
}

const CALLOUT_ICON = {
  neutral: InfoIcon,
  info: InfoIcon,
  success: CheckCircle2Icon,
  warning: AlertTriangleIcon,
  danger: OctagonAlertIcon,
} as const;

export function UiCallout({ props }: UiComponentArgs<"Callout">): ReactElement {
  const tone: UiTone = props.tone ?? "info";
  const Icon = CALLOUT_ICON[tone];
  return (
    <div
      role={tone === "danger" || tone === "warning" ? "alert" : "note"}
      className={cn("flex gap-2 rounded-md border px-3 py-2 text-sm", TONE_PILL[tone])}
    >
      <Icon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <div className="min-w-0">
        {props.title && <div className="font-medium">{props.title}</div>}
        <p className="whitespace-pre-wrap break-words text-foreground/90">{props.text}</p>
      </div>
    </div>
  );
}

const TREND = {
  up: { Icon: TrendingUpIcon, tone: TONE_TEXT.success },
  down: { Icon: TrendingDownIcon, tone: TONE_TEXT.danger },
  flat: { Icon: null, tone: TONE_TEXT.neutral },
} as const;

export function UiMetric({ props }: UiComponentArgs<"Metric">): ReactElement {
  const trend = TREND[props.trend ?? "flat"];
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-md border border-border px-3 py-2">
      <span className="truncate text-xs text-muted-foreground">{props.label}</span>
      <span className="truncate text-xl font-semibold tabular-nums text-foreground">
        {props.value}
      </span>
      {props.delta && (
        <span className={cn("flex items-center gap-1 text-xs tabular-nums", trend.tone)}>
          {trend.Icon && <trend.Icon className="size-3" aria-hidden />}
          {props.delta}
        </span>
      )}
      {props.hint && <span className="text-xs text-muted-foreground">{props.hint}</span>}
    </div>
  );
}

const PROGRESS_FILL: Record<UiTone, string> = {
  neutral: "",
  info: "[&>[data-slot=progress-indicator]]:bg-[var(--acc-cyan)]",
  success: "[&>[data-slot=progress-indicator]]:bg-[var(--acc-green)]",
  warning: "[&>[data-slot=progress-indicator]]:bg-[var(--acc-orange)]",
  danger: "[&>[data-slot=progress-indicator]]:bg-[var(--acc-red)]",
};

export function UiProgress({ props }: UiComponentArgs<"Progress">): ReactElement {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {props.label && (
        <div className="flex items-baseline justify-between gap-2 text-xs">
          <span className="truncate text-muted-foreground">{props.label}</span>
          <span className="tabular-nums text-foreground">{Math.round(props.value)}%</span>
        </div>
      )}
      <Progress
        value={props.value}
        aria-label={props.label ?? undefined}
        className={PROGRESS_FILL[props.tone ?? "neutral"]}
      />
    </div>
  );
}

export function UiCodeSnippet({ props }: UiComponentArgs<"CodeSnippet">): ReactElement {
  const language = props.language ?? "text";
  // The transcript's own code block (phone layout, cached highlighting), its
  // body capped so a long snippet scrolls under the header.
  return (
    <div className="min-w-0 [&>*]:my-0 [&_pre]:max-h-80 [&_pre]:overflow-y-auto">
      <MarkdownCodeBlock
        language={props.title ?? language}
        highlightLanguage={language}
        code={props.code}
        showTerminalButton={false}
      />
    </div>
  );
}
