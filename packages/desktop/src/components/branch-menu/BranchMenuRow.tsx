import type { ReactElement, ReactNode } from "react";

import { cn } from "@/lib/utils";

/** The menu's label and value pairs: side by side, one over the other on phone. */
export function BranchMenuRows({
  label,
  children,
}: {
  /** Names the group for assistive tech. */
  label: string;
  children: ReactNode;
}): ReactElement {
  return (
    <dl
      aria-label={label}
      className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 px-3 py-3 text-xs phone:grid-cols-1 phone:gap-y-0 phone:px-4 phone:text-sm"
    >
      {children}
    </dl>
  );
}

export function BranchMenuRow({
  label,
  className,
  children,
}: {
  label: ReactNode;
  className?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <>
      <dt className="flex min-h-7 items-center self-start text-muted-foreground phone:min-h-0 phone:pt-2 phone:text-xs">
        {label}
      </dt>
      <dd
        className={cn(
          "flex min-h-7 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 phone:min-h-11",
          className,
        )}
      >
        {children}
      </dd>
    </>
  );
}

/** A value that opens something: a page of the menu, a pull request. */
export const BRANCH_MENU_BUTTON_CLASS =
  "flex min-h-7 min-w-0 items-center gap-1.5 rounded-md text-left outline-none transition-colors duration-150 focus-visible:ring-[3px] focus-visible:ring-ring/50 phone:min-h-11";
