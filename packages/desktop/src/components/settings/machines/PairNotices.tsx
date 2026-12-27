import type { ReactNode } from "react";
import { CircleAlert, CircleCheck } from "lucide-react";
import type { PairFailure } from "./pair-errors";

/** A pairing failure: what went wrong, what to do, the service's words, then actions. */
export function PairFailureNotice({
  failure,
  children,
}: {
  failure: PairFailure;
  children?: ReactNode;
}): React.JSX.Element {
  return (
    <div
      role="alert"
      className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3"
    >
      <p className="flex items-center gap-1.5 text-sm font-medium text-destructive">
        <CircleAlert className="size-4 shrink-0" aria-hidden />
        {failure.title}
      </p>
      <p className="text-xs leading-snug text-foreground">{failure.action}</p>
      {failure.detail ? (
        <p className="break-words font-mono text-[11px] text-muted-foreground">{failure.detail}</p>
      ) : null}
      {children ? <div className="flex flex-wrap gap-2 pt-1">{children}</div> : null}
    </div>
  );
}

/** A pairing that worked, in the ready green: `children` names the machine. */
export function PairSuccessNotice({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <div
      role="status"
      className="flex items-start gap-2 rounded-lg border border-[var(--acc-green)]/30 bg-[var(--acc-green)]/10 px-4 py-3"
    >
      <CircleCheck className="mt-0.5 size-4 shrink-0 text-[var(--acc-green)]" aria-hidden />
      <div className="min-w-0 space-y-0.5">{children}</div>
    </div>
  );
}
