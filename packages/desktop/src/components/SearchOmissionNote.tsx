import type { ReactElement, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** The amber glyph a search-omission line leads with. */
export function SearchOmissionIcon({
  icon: Icon,
  className,
}: {
  icon: LucideIcon;
  className?: string;
}): ReactElement {
  return <Icon aria-hidden className={cn("size-3 shrink-0 text-[var(--acc-yellow)]", className)} />;
}

/**
 * One quiet line above search results saying what the search left out or
 * could not apply (files too large to search, entries it couldn't read).
 * Information, not an alert: the results stay usable.
 */
export function SearchOmissionNote({
  icon,
  className,
  children,
}: {
  icon: LucideIcon;
  className?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      role="status"
      className={cn("flex items-center gap-1.5 text-[11px] text-muted-foreground", className)}
    >
      <SearchOmissionIcon icon={icon} />
      {children}
    </div>
  );
}
