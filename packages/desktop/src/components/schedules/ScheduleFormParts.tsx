import { useId, type ReactElement } from "react";
import { cn } from "@/lib/utils";

/** The schedule editor's form pieces, shared by its target, action and machine fields. */

export function TargetKindCard({
  selected,
  icon,
  title,
  description,
  onSelect,
}: {
  selected: boolean;
  icon: ReactElement;
  title: string;
  description: string;
  onSelect: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "flex flex-col gap-1 rounded-lg border px-3 py-2 text-left transition-colors",
        selected
          ? "border-primary bg-primary/5"
          : "border-border hover:border-border hover:bg-accent/40",
      )}
    >
      <span className="flex items-center gap-1.5 text-sm font-medium">
        <span className={selected ? "text-primary" : "text-muted-foreground"}>{icon}</span>
        {title}
      </span>
      <span className="text-xs text-muted-foreground">{description}</span>
    </button>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactElement;
}): ReactElement {
  const hintId = useId();
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
      {hint && (
        <span id={hintId} className="text-[11px] text-muted-foreground/80">
          {hint}
        </span>
      )}
    </label>
  );
}
