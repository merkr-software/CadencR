import type { ReactElement, ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { TONE_PILL, type UiTone } from "@/components/generative-ui/ui-tones";
import { cn } from "@/lib/utils";

/** A status pill on the app's `Badge`; `compact` fits a card's title row. */
export function TonePill({
  tone,
  compact = false,
  className,
  children,
}: {
  tone: UiTone;
  compact?: boolean;
  className?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <Badge
      variant="outline"
      className={cn(TONE_PILL[tone], compact && "px-1.5 py-0 text-[11px]", className)}
    >
      {children}
    </Badge>
  );
}
