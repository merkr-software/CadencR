import type { ReactElement } from "react";
import { Skeleton } from "@cadencr/tab-kit";

import { SUBJECT } from "@/lib/morph";

/** The page being opened: its title is known already, the rest is on its way. */
export function DetailSkeleton({ title }: { title: string }): ReactElement {
  return (
    <div
      role="status"
      aria-label="Loading it"
      className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-6 py-6"
    >
      <h1 className="w-fit text-xl leading-7 font-semibold text-balance" style={SUBJECT}>
        {title}
      </h1>
      <Skeleton className="h-6 w-80" />
      <div className="mt-4 flex max-w-2xl flex-col gap-2.5">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    </div>
  );
}
