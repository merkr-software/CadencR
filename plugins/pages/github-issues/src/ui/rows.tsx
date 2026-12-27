import type { KeyboardEvent, ReactElement, ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import { Button, Skeleton } from "@cadencr/tab-kit";

import type { Conversations } from "@/agents/conversations";
import { FailureLine } from "./Failure";

/** Rows of buttons marked `data-row`: arrows, or J and K, move between them. */
export function Rows({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <div role="group" aria-label={label} onKeyDown={moveFocus} className="flex flex-col gap-8">
      {children}
    </div>
  );
}

function moveFocus(event: KeyboardEvent<HTMLElement>): void {
  const step = { ArrowDown: 1, j: 1, ArrowUp: -1, k: -1 }[event.key];
  if (!step || event.metaKey || event.ctrlKey || event.altKey) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-row]")];
  const next = rows[rows.findIndex((row) => row === document.activeElement) + step];
  if (!next) return;
  event.preventDefault();
  next.focus();
  next.scrollIntoView({ block: "nearest" });
}

export function RowGroup({
  title,
  total,
  children,
}: {
  title?: string;
  total?: number;
  children: ReactNode;
}): ReactElement {
  return (
    <section className="flex flex-col gap-2.5">
      {title && (
        <h2 className="flex items-baseline gap-2 text-[15px] font-semibold">
          {title}
          {total !== undefined && (
            <span className="text-xs font-normal text-muted-foreground tabular-nums">{total}</span>
          )}
        </h2>
      )}
      <div className="divide-y divide-border/70 rounded-lg border border-border bg-card">
        {children}
      </div>
    </section>
  );
}

/** The rows are right, and say nothing of what agents do. */
export function AgentsUnknown({
  conversations: { error, refresh },
}: {
  conversations: Conversations;
}): ReactElement | null {
  return error && <FailureLine about="Your agents" error={error} onRetry={refresh} />;
}

/** Asked for, never automatic: each page is a request GitHub counts. */
export function LoadMore({
  loading,
  onLoad,
}: {
  loading: boolean;
  onLoad: () => void;
}): ReactElement {
  return (
    <div className="flex justify-center">
      <Button size="sm" variant="outline" disabled={loading} onClick={onLoad}>
        {loading && <LoaderCircle aria-hidden className="motion-safe:animate-spin" />}
        {loading ? "Loading…" : "Load more"}
      </Button>
    </div>
  );
}

export function RowsSkeleton({ label }: { label: string }): ReactElement {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-2.5">
      <Skeleton className="h-5 w-32" />
      <div className="divide-y divide-border/70 rounded-lg border border-border bg-card">
        {[64, 48, 72, 56, 60].map((width) => (
          <div key={width} className="flex items-center gap-3 px-4 py-3">
            <Skeleton className="size-8 rounded-full" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-4" style={{ width: `${width}%` }} />
              <Skeleton className="h-3 w-48" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
