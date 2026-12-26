import { useEffect, useState, type ReactElement } from "react";
import { CircleAlert, Plug } from "lucide-react";
import { Button, EmptyState } from "@cadencr/tab-kit";

import type { PageError, PageErrorKind } from "@/lib/errors";

const TITLES: Record<PageErrorKind, string> = {
  "not-connected": "Connect GitHub",
  "signed-out": "GitHub refused the connection",
  "rate-limited": "GitHub asks to slow down",
  "not-found": "Nothing to show here",
  moved: "This list is out of date",
  "new-commits": "New commits were pushed",
  refused: "GitHub said no",
  unavailable: "GitHub is not answering",
  declined: "You did not confirm it",
  failed: "This could not be done",
};

/** Why there is nothing to show, and the one thing to do about it. */
export function Failure({
  error,
  onRetry,
}: {
  error: PageError;
  onRetry: () => void;
}): ReactElement {
  const wait = useSecondsUntil(error.retryAt);
  const connection = error.kind === "not-connected" || error.kind === "signed-out";
  return (
    <div role="alert" className="flex h-full min-h-64 items-center justify-center">
      <EmptyState
        icon={connection ? <Plug aria-hidden /> : <CircleAlert aria-hidden />}
        title={TITLES[error.kind]}
        description={error.message}
        action={
          <Button size="sm" variant="outline" disabled={wait > 0} onClick={onRetry}>
            {wait > 0 ? `Try again in ${wait} s` : "Try again"}
          </Button>
        }
      />
    </div>
  );
}

/** The same in one line, where the rest of the page is fine. */
export function FailureLine({
  error,
  about,
  onRetry,
}: {
  error: PageError;
  /** What it happened to, when that is not obvious. */
  about?: string;
  onRetry: () => void;
}): ReactElement {
  return (
    <p role="alert" className="flex flex-wrap items-center gap-x-2 text-xs text-destructive">
      {about && `${about}: `}
      {error.kind === "unavailable" ? (
        // What the network said helps few people: it is there for who points at it.
        <span title={error.message}>{TITLES.unavailable}</span>
      ) : (
        error.message
      )}
      <Button size="xs" variant="outline" className="text-foreground" onClick={onRetry}>
        Try again
      </Button>
    </p>
  );
}

function useSecondsUntil(at: number | null): number {
  const [now, setNow] = useState(Date.now);
  const seconds = at === null ? 0 : Math.max(0, Math.ceil((at - now) / 1000));
  const waiting = seconds > 0;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [waiting]);
  return seconds;
}
