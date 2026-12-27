import type { ReactElement, ReactNode } from "react";

/** One subject of the column beside the discussion. */
export function Block({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <section className="flex flex-col gap-2.5 py-4 first:pt-0">
      <h2 className="text-xs font-medium text-muted-foreground">{title}</h2>
      {children}
    </section>
  );
}
