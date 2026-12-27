import type { ReactElement, ReactNode } from "react";
import { cn } from "@cadencr/tab-kit";

/**
 * An opened issue or pull request. Beside each other when there is room; on a
 * narrow page the next step stays above the discussion, and the facts go last.
 */
export function DetailGrid({
  heading,
  next,
  facts,
  children,
}: {
  heading: ReactNode;
  /** What there is to do now, if anything. */
  next: ReactNode;
  facts: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto grid w-full max-w-6xl gap-x-12 gap-y-8 px-6 pt-6 pb-16 @4xl:grid-cols-[minmax(0,1fr)_17rem] @4xl:grid-rows-[auto_auto_1fr] @4xl:gap-y-4">
        <div className="flex min-w-0 flex-col gap-3 @4xl:col-span-2 @4xl:pb-4">{heading}</div>
        {next && (
          <aside
            aria-label="Next step"
            className="flex min-w-0 flex-col divide-y divide-border border-b border-border @4xl:col-start-2 @4xl:row-start-2"
          >
            {next}
          </aside>
        )}
        <div className="flex min-w-0 flex-col gap-8 @4xl:col-start-1 @4xl:row-span-2 @4xl:row-start-2">
          {children}
        </div>
        <aside
          aria-label="About it"
          className={cn(
            "flex min-w-0 flex-col divide-y divide-border border-t border-border pt-6 @4xl:col-start-2 @4xl:border-t-0 @4xl:pt-0",
            next ? "@4xl:row-start-3" : "@4xl:row-span-2 @4xl:row-start-2",
          )}
        >
          {facts}
        </aside>
      </div>
    </div>
  );
}
