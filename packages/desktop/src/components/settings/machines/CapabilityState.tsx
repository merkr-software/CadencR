import { CircleAlert, CircleHelp, CircleMinus } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * `ready`: the green ready dot (`--acc-green`). `action`: amber, with its
 * icon, because the user has something to do (sign in, install Git).
 * `unknown` and `off`: muted, nothing is wrong that CadencR can tell.
 */
export type CapabilityTone = "ready" | "action" | "unknown" | "off";

export function CapabilityState({
  tone,
  label,
}: {
  tone: CapabilityTone;
  label: string;
}): React.JSX.Element {
  return (
    <span
      data-tone={tone}
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium",
        tone === "ready" && "text-foreground",
        tone === "action" && "text-[var(--acc-yellow)]",
        (tone === "unknown" || tone === "off") && "text-muted-foreground",
      )}
    >
      {tone === "ready" ? <ReadyDot /> : null}
      {tone === "action" ? <CircleAlert className="size-3.5" aria-hidden /> : null}
      {tone === "unknown" ? <CircleHelp className="size-3.5" aria-hidden /> : null}
      {tone === "off" ? <CircleMinus className="size-3.5" aria-hidden /> : null}
      {label}
    </span>
  );
}

/** The green ready dot (`--acc-green`): something answers, runs or is connected now. */
export function ReadyDot(): React.JSX.Element {
  return (
    <span
      aria-hidden
      className="size-2 shrink-0 rounded-full bg-[var(--acc-green)] shadow-[0_0_0_2px_color-mix(in_oklab,var(--acc-green)_25%,transparent)]"
    />
  );
}
