import { useState, type ReactElement } from "react";
import {
  CircleCheck,
  CircleDashed,
  CircleX,
  Clock,
  GitMerge,
  LoaderCircle,
  TriangleAlert,
} from "lucide-react";
import type {
  MergeAction,
  MergeChoice,
  MergeMethod,
  MergeReadiness,
  PrMergeStatus,
} from "@cadencr/tab-sdk/api";
import {
  Button,
  Checkbox,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  cn,
} from "@cadencr/tab-kit";

const READINESS: Record<
  MergeReadiness,
  { text: string; icon: typeof CircleCheck; className: string }
> = {
  ready: { text: "Ready to merge", icon: CircleCheck, className: "text-acc-green" },
  blocked: { text: "Not ready to merge", icon: CircleX, className: "text-muted-foreground" },
  checking: { text: "GitHub is checking it", icon: CircleDashed, className: "text-acc-yellow" },
  conflicts: {
    text: "Conflicts with the target branch",
    icon: TriangleAlert,
    className: "text-destructive",
  },
  behind: { text: "Behind the target branch", icon: Clock, className: "text-acc-yellow" },
  draft: { text: "Still a draft", icon: CircleDashed, className: "text-muted-foreground" },
  closed: { text: "Closed", icon: CircleX, className: "text-muted-foreground" },
};
const ACTIONS: Record<MergeAction, string> = {
  merge: "Merge",
  auto_merge: "Merge when it is ready",
  enqueue: "Add to the merge queue",
  enqueue_when_ready: "Queue when it is ready",
};
const METHODS: Record<MergeMethod, string> = {
  merge: "Merge commit",
  squash: "Squash into one commit",
  rebase: "Rebase the commits",
  rebase_merge: "Rebase, then merge",
  fast_forward: "Fast-forward",
  squash_fast_forward: "Squash, then fast-forward",
};

export interface MergeBoxProps {
  status: PrMergeStatus;
  /** Merging is what the user is here for, not reviewing. */
  next: boolean;
  busy: string | null;
  onMerge: (choice: MergeChoice) => Promise<boolean>;
  onCancel: () => void;
}

/** Whether it can land, why not, and the way to land it. */
export function MergeBox({ status, next, busy, onMerge, onCancel }: MergeBoxProps): ReactElement {
  const { text, icon: Icon, className } = READINESS[status.readiness];
  const pending = status.auto_merge
    ? "Merges by itself once it is ready"
    : status.queue_entry
      ? status.queue_entry.ahead
        ? `In the merge queue, ${status.queue_entry.ahead} before it`
        : "In the merge queue"
      : null;
  return (
    <div className="flex flex-col gap-2.5">
      <p className="flex items-center gap-2 text-[13px] font-medium">
        <Icon aria-hidden className={cn("size-4 shrink-0", className)} />
        {text}
      </p>
      {status.reasons.length > 0 && (
        <ul className="flex flex-col gap-1 pl-6 text-xs text-muted-foreground">
          {status.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
      {pending ? (
        <div className="flex flex-col items-start gap-2 pl-6 text-xs">
          {pending}
          {status.cancellable && (
            <Button size="xs" variant="outline" disabled={busy !== null} onClick={onCancel}>
              {busy === "cancel-merge" ? "Cancelling…" : "Cancel it"}
            </Button>
          )}
        </div>
      ) : (
        <Merge status={status} next={next} busy={busy} onMerge={onMerge} />
      )}
    </div>
  );
}

function Merge({
  status,
  next,
  busy,
  onMerge,
}: Pick<MergeBoxProps, "status" | "next" | "busy" | "onMerge">): ReactElement | null {
  const [action] = status.actions;
  const [open, setOpen] = useState(false);
  const [method, setMethod] = useState<MergeMethod | null>(null);
  const [remove, setRemove] = useState<boolean | null>(null);
  if (!action || status.can_merge === false) return null;
  const merging = busy === "merge";
  const chosen = method ?? status.default_method ?? status.methods[0] ?? null;
  const { configurable, deferred, default: usual } = status.delete_source_branch;
  const mayRemove = configurable && (action === "merge" || deferred);
  const land = async (): Promise<void> => {
    const done = await onMerge({
      action,
      expected_head_sha: status.head_sha,
      ...(chosen ? { method: chosen } : {}),
      ...(mayRemove ? { delete_source_branch: remove ?? usual } : {}),
    });
    if (done) setOpen(false);
  };
  const button = {
    size: "sm",
    variant: next && status.readiness === "ready" ? "default" : "outline",
  } as const;
  const mark = merging ? (
    <LoaderCircle aria-hidden className="motion-safe:animate-spin" />
  ) : (
    <GitMerge aria-hidden />
  );
  // Nothing to choose: CadencR asks the user to confirm in any case.
  if (status.methods.length < 2 && !mayRemove)
    return (
      <Button {...button} disabled={busy !== null} onClick={() => void land()}>
        {mark}
        {ACTIONS[action]}…
      </Button>
    );
  return (
    <Popover open={open} onOpenChange={(next) => !merging && setOpen(next)}>
      <PopoverTrigger asChild>
        <Button {...button}>
          {mark}
          {ACTIONS[action]}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-72 flex-col gap-3">
        {status.methods.length > 1 && chosen && (
          <Select
            value={chosen}
            disabled={merging}
            onValueChange={(value) =>
              setMethod(status.methods.find((one) => one === value) ?? null)
            }
          >
            <SelectTrigger size="sm" aria-label="How to merge" className="w-full text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {status.methods.map((one) => (
                <SelectItem key={one} value={one}>
                  {METHODS[one]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {mayRemove && (
          <label className="flex items-center gap-2 text-xs">
            <Checkbox
              checked={remove ?? usual}
              disabled={merging}
              onCheckedChange={(checked) => setRemove(checked === true)}
            />
            Delete its branch afterwards
          </label>
        )}
        <Button size="sm" disabled={busy !== null} onClick={() => void land()}>
          {merging && <LoaderCircle aria-hidden className="motion-safe:animate-spin" />}
          {ACTIONS[action]} #{status.pr_number}…
        </Button>
      </PopoverContent>
    </Popover>
  );
}
