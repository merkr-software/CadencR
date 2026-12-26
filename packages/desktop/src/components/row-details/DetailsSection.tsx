import type { ReactElement, ReactNode } from "react";

/** One block of the details, under its quiet name. */
export function DetailsSection({
  title,
  icon,
  aside,
  children,
}: {
  title: string;
  /** Before the name, where it says whose block it is. */
  icon?: ReactNode;
  /** At the far end of the name's line. */
  aside?: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <section className="flex flex-col gap-2 px-3.5 py-3">
      <h3 className="flex items-baseline justify-between gap-2 text-[11px] leading-4 font-medium text-muted-foreground">
        <span className="flex min-w-0 items-center gap-1.5">
          {icon}
          <span className="min-w-0 truncate">{title}</span>
        </span>
        {aside}
      </h3>
      {children}
    </section>
  );
}
