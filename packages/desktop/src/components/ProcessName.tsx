import { memo, type ReactElement } from "react";
import { SquareTerminal, Unlink, type LucideIcon } from "lucide-react";
import type { ProcessResources } from "@/api/generated";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";

/**
 * A process, and where it comes from when its agent did not start it or is gone.
 * In a flex row too narrow for all of it, only the name shortens.
 */
export const ProcessName = memo(function ProcessName({
  name,
  source,
  count = 1,
}: Pick<ProcessResources, "name" | "source"> & { count?: number }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <>
      <span className="min-w-0 truncate font-mono text-[11px]">{name}</span>
      {count > 1 && <span className="shrink-0 whitespace-pre"> ×{count}</span>}
      {source === "terminal" && (
        <Origin
          icon={SquareTerminal}
          tint="text-[var(--acc-cyan)]"
          label={t("sidebar.resources.terminal", "terminal")}
        />
      )}
      {source === "detached" && (
        <Origin
          icon={Unlink}
          tint="text-[var(--acc-orange)]"
          label={t("sidebar.resources.detached", "detached")}
        />
      )}
    </>
  );
});

function Origin({
  icon: Icon,
  tint,
  label,
}: {
  icon: LucideIcon;
  tint: string;
  label: string;
}): ReactElement {
  return (
    <span className="shrink-0 whitespace-pre">
      {" "}
      <Icon aria-hidden className={cn("mr-1 ml-0.5 inline size-3 align-[-2px]", tint)} />
      <span className="opacity-70">{label}</span>
    </span>
  );
}
