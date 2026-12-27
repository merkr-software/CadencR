import type { ReactElement } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

export function FoldButton({
  open,
  onToggle,
  label,
}: {
  open: boolean;
  onToggle: () => void;
  label: string;
}): ReactElement {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={label}
      onClick={onToggle}
      className="-ml-1 flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none phone:-ml-2 phone:size-7 phone:hit-area hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-control-focus-ring"
    >
      <ChevronRight
        aria-hidden
        className={cn("size-3 transition-transform", open && "rotate-90")}
      />
    </button>
  );
}
