import type { ComponentProps, ReactElement, ReactNode } from "react";
import {
  ArrowUpIcon,
  CircleDashedIcon,
  ClockIcon,
  GitMergeIcon,
  Loader2Icon,
  MessageSquareIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
  WrenchIcon,
  type LucideIcon,
} from "lucide-react";
import type { PrMergeStatus } from "@/api/generated";
import { ReadinessIcon } from "@/components/PrMergeBar";
import { PR_ICON_STYLE, type PrIndicatorTone } from "@/components/PrStatusIndicators";
import type { Button } from "@/components/ui/button";
import type { PrStepKind } from "@/lib/home/pr-steps";
import { cn } from "@/lib/utils";
import { HOME_META_CLASS } from "./home-row";

const STEP_ICON: Record<Exclude<PrStepKind, "checks">, LucideIcon> = {
  resolve_conflicts: TriangleAlertIcon,
  push: ArrowUpIcon,
  fix_ci: WrenchIcon,
  address_review: MessageSquareIcon,
  update: RefreshCwIcon,
  mark_ready: CircleDashedIcon,
  approval: ClockIcon,
  merge: GitMergeIcon,
};

export function HomePrStepIcon({
  kind,
  merge,
}: {
  kind: PrStepKind;
  merge: PrMergeStatus | undefined;
}): ReactElement {
  if (kind === "merge" && merge) return <ReadinessIcon status={merge} className="size-4" />;
  if (kind === "checks") return <Loader2Icon className="size-4 animate-spin" />;
  const Icon = STEP_ICON[kind];
  return <Icon className="size-4" />;
}

export type PrStepButtonStyle = Pick<
  ComponentProps<typeof Button>,
  "size" | "variant" | "className"
>;

/** A label longer than the pane takes a second line: some languages need it. */
const WRAPPING_LABEL = "h-auto min-w-0 shrink py-1 text-left whitespace-normal phone:min-h-11";

/** The button of the next step on a pull request leads; the ones after it wait their turn. */
export const PR_STEP_BUTTON: Record<"next" | "later", PrStepButtonStyle> = {
  next: { size: "sm", className: cn(WRAPPING_LABEL, "min-h-8 text-[13px]") },
  // Its label ends where the lines do.
  later: {
    size: "xs",
    variant: "ghost",
    className: cn(WRAPPING_LABEL, "-mr-1.5 min-h-6 px-1.5"),
  },
};

/** The ground of the step to take, in the tone of what it is about. */
const STEP_WASH: Record<PrIndicatorTone, string> = {
  blocked: "bg-[var(--acc-orange)]/10",
  danger: "bg-[var(--acc-red)]/10",
  merged: "bg-[var(--acc-green)]/10",
  neutral: "bg-foreground/[0.05]",
  ready: "bg-[var(--acc-cyan)]/10",
  unresolved: "bg-[var(--acc-yellow)]/10",
};

/**
 * The one thing to do now, on a ground of its own: what it is, what it is
 * about, and the button that does it. `calm` when there is only to wait.
 */
export function HomePrNextStep({
  icon,
  tone,
  calm = false,
  title,
  detail,
  action,
  children,
}: {
  icon: ReactNode;
  tone: PrIndicatorTone;
  calm?: boolean;
  title: string;
  detail: string | null;
  action?: ReactNode;
  children?: ReactNode;
}): ReactElement {
  return (
    <div
      data-home-pr-next
      className={cn(
        "my-1.5 -mr-2 -ml-3 rounded-lg py-2.5 pr-2.5 pl-3 transition-colors duration-150",
        STEP_WASH[calm ? "neutral" : tone],
      )}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-40 flex-1 items-start gap-2">
          <span aria-hidden className={cn("mt-0.5 shrink-0", PR_ICON_STYLE[tone])}>
            {icon}
          </span>
          <div className="min-w-0">
            <p className="text-sm leading-5 font-semibold text-pretty text-foreground">{title}</p>
            {detail && (
              <p className="line-clamp-3 text-xs leading-4.5 break-words text-foreground/70">
                {detail}
              </p>
            )}
          </div>
        </div>
        {action && <div className="flex max-w-full items-center gap-2 pl-6">{action}</div>}
      </div>
      {children}
    </div>
  );
}

/** A step after the next one: a quiet line, its action at the end. */
export function HomePrLaterStep({
  icon,
  tone,
  title,
  detail,
  action,
}: {
  icon: ReactNode;
  tone: PrIndicatorTone;
  title: string;
  detail: string | null;
  action?: ReactNode;
}): ReactElement {
  return (
    <li className="flex min-h-7 min-w-0 flex-wrap items-center gap-x-2 phone:min-h-11">
      <span aria-hidden className={cn("shrink-0", PR_ICON_STYLE[tone])}>
        {icon}
      </span>
      {/* The detail gives way first; an action the title leaves no room for goes under it. */}
      <span className="flex max-w-[calc(100%-1.5rem)] grow items-baseline gap-2">
        <span className="min-w-0">{title}</span>
        {detail && (
          <span title={detail} className={cn("w-0 flex-1 truncate", HOME_META_CLASS)}>
            {detail}
          </span>
        )}
      </span>
      {action && (
        <span className="ml-auto flex max-w-[calc(100%-1.5rem)] items-center gap-1">{action}</span>
      )}
    </li>
  );
}
