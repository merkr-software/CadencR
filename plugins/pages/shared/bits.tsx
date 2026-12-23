import { useEffect, useState, type ReactElement } from "react";
import { CircleAlert, CircleCheck, CircleDashed, CircleDot, CircleX, Plug } from "lucide-react";
import { Button, EmptyState, cn } from "@cadencr/tab-kit";

import type { StatusTone, Ticket, TicketError } from "./ticket";

const TONES: Record<StatusTone, { icon: typeof CircleDot; className: string }> = {
  todo: { icon: CircleDashed, className: "text-muted-foreground" },
  active: { icon: CircleDot, className: "text-primary" },
  done: { icon: CircleCheck, className: "text-acc-green" },
  cancelled: { icon: CircleX, className: "text-muted-foreground" },
};

/** Shape and name carry the status; color only helps. */
export function StatusIcon({ status }: { status: Ticket["status"] }): ReactElement {
  const { icon: Icon, className } = TONES[status.tone];
  return <Icon aria-label={status.name} className={cn("size-3.5 shrink-0", className)} />;
}

const FORMAT = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 31_536_000],
  ["month", 2_592_000],
  ["week", 604_800],
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
];

export function ago(date: string): string {
  const seconds = (Date.parse(date) - Date.now()) / 1000;
  if (Number.isNaN(seconds)) return "";
  const unit = UNITS.find(([, size]) => Math.abs(seconds) >= size);
  return unit ? FORMAT.format(Math.round(seconds / unit[1]), unit[0]) : "just now";
}

/** Why there is nothing to show, and the one thing to do about it. */
export function Failure({
  error,
  tool,
  onRetry,
}: {
  error: TicketError;
  tool: string;
  onRetry: () => void;
}): ReactElement {
  const wait = useSecondsUntil(error.retryAt);
  const connection = error.kind === "not-connected" || error.kind === "refused";
  const titles = {
    "not-connected": `Connect ${tool}`,
    refused: `${tool} refused the connection`,
    "rate-limited": `${tool} asks to slow down`,
    "not-found": "Nothing to show here",
    moved: "This list is out of date",
    unavailable: `${tool} is not answering`,
  } as const;
  return (
    <div role="alert" className="flex h-full items-center justify-center">
      <EmptyState
        icon={connection ? <Plug aria-hidden /> : <CircleAlert aria-hidden />}
        title={titles[error.kind]}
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

function useSecondsUntil(at: number | null): number {
  const left = (): number => (at === null ? 0 : Math.max(0, Math.ceil((at - Date.now()) / 1000)));
  const [seconds, setSeconds] = useState(left);
  useEffect(() => {
    setSeconds(left());
    if (at === null) return;
    const timer = setInterval(() => {
      const next = left();
      setSeconds(next);
      if (next === 0) clearInterval(timer);
    }, 1_000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at]);
  return seconds;
}
