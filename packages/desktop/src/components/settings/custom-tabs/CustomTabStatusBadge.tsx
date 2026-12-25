import type { ReactNode } from "react";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import type { CustomTabStatus } from "./custom-tab-model";
import { CUSTOM_TAB_STATUS, type StatusTone } from "./custom-tab-status";

// Literal class strings: Tailwind only emits arbitrary values it finds verbatim.
const TONE_CLASS: Record<StatusTone, string> = {
  ready: "bg-[color-mix(in_oklab,var(--acc-green)_14%,transparent)] text-[var(--acc-green)]",
  blocking: "bg-[color-mix(in_oklab,var(--acc-red)_14%,transparent)] text-[var(--acc-red)]",
  waiting: "bg-[color-mix(in_oklab,var(--acc-orange)_14%,transparent)] text-[var(--acc-orange)]",
  muted: "bg-muted text-muted-foreground",
};

export function StatusBadge({
  tone,
  children,
}: {
  tone: StatusTone;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <span
      className={cn(
        "shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none",
        TONE_CLASS[tone],
      )}
    >
      {children}
    </span>
  );
}

export function CustomTabStatusBadge({ status }: { status: CustomTabStatus }): React.JSX.Element {
  const { t } = useUiTranslation();
  const { tone, label } = CUSTOM_TAB_STATUS[status](t);
  return <StatusBadge tone={tone}>{label}</StatusBadge>;
}
