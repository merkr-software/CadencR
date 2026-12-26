import { useState, type ReactElement } from "react";
import { Check, LoaderCircle, MessageSquare, OctagonAlert } from "lucide-react";
import type { PluginReviewEvent } from "@cadencr/tab-sdk/api";
import { Button, Popover, PopoverContent, PopoverTrigger, Textarea, cn } from "@cadencr/tab-kit";

import { usePageShortcut } from "@/lib/shortcuts";
import { count } from "@/lib/text";
import { cannotSend, isEmpty } from "./draft";
import type { DraftReviewStore } from "./useDraftReview";

const EVENTS: {
  value: PluginReviewEvent;
  title: string;
  about: string;
  icon: typeof Check;
  className: string;
}[] = [
  {
    value: "comment",
    title: "Only comment",
    about: "Your remarks, without a decision.",
    icon: MessageSquare,
    className: "text-muted-foreground",
  },
  {
    value: "approve",
    title: "Approve",
    about: "It can be merged as it is.",
    icon: Check,
    className: "text-acc-green",
  },
  {
    value: "request_changes",
    title: "Ask for changes",
    about: "It should not be merged before they are made.",
    icon: OctagonAlert,
    className: "text-acc-orange",
  },
];

/** The last step of a review: a decision, a few words, and everything written on lines. */
export function FinishReview({
  store,
  headSha,
  isAuthor,
  sending,
  onSend,
}: {
  store: DraftReviewStore;
  /** The commit it is about: the last one that was on screen. */
  headSha: string;
  isAuthor: boolean;
  sending: boolean;
  onSend: (event: PluginReviewEvent) => Promise<boolean>;
}): ReactElement {
  const { draft } = store;
  const [open, setOpen] = useState(false);
  const keys = usePageShortcut("review", () => setOpen(true));
  // A decision is about one commit: on the next one it is to take again.
  const [decision, setDecision] = useState<{ event: PluginReviewEvent; headSha: string }>();
  const event = decision?.headSha === headSha ? decision.event : "comment";
  const problem = cannotSend(draft, event, { isAuthor, headSha });
  const total = draft.comments.length;
  const send = async (): Promise<void> => {
    if (!(await onSend(event))) return;
    setDecision(undefined);
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" title={`Finish review${keys}`}>
          {sending && <LoaderCircle aria-hidden className="motion-safe:animate-spin" />}
          Finish review
          {total > 0 && (
            <span
              aria-label={count(total, "comment")}
              className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary-foreground/15 px-1.5 text-xs tabular-nums"
            >
              {total}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="flex w-96 flex-col gap-3"
        onKeyDown={(key) => {
          if (key.key === "Enter" && (key.metaKey || key.ctrlKey) && !problem && !sending)
            void send();
        }}
      >
        <Textarea
          autoFocus
          aria-label="Your review in a few words"
          placeholder="Your review in a few words"
          value={draft.body}
          disabled={sending}
          onChange={(change) => store.setBody(change.target.value, headSha)}
          className="field-sizing-content max-h-64 min-h-20 resize-none leading-relaxed md:text-[13px]"
        />
        <div role="radiogroup" aria-label="Your decision" className="flex flex-col gap-1">
          {EVENTS.map((option) => (
            <Choice
              key={option.value}
              option={option}
              checked={option.value === event}
              disabled={sending || (isAuthor && option.value !== "comment")}
              onChoose={() => setDecision({ event: option.value, headSha })}
            />
          ))}
        </div>
        <Actions
          total={total}
          sending={sending}
          blocked={problem !== null}
          onSend={() => void send()}
          onDiscard={
            isEmpty(draft)
              ? null
              : () => {
                  store.clear();
                  setOpen(false);
                }
          }
        />
        {(problem ?? isAuthor) && (
          <p className="text-xs text-muted-foreground">
            {problem ?? "GitHub lets you only comment on your own pull request."}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}

function Actions({
  total,
  sending,
  blocked,
  onSend,
  onDiscard,
}: {
  total: number;
  sending: boolean;
  blocked: boolean;
  onSend: () => void;
  /** Only when there is something to lose, which is asked twice. */
  onDiscard: (() => void) | null;
}): ReactElement {
  const [sure, setSure] = useState(false);
  return (
    <div className="flex items-center gap-2">
      {onDiscard && (
        <Button
          size="sm"
          variant="ghost"
          disabled={sending}
          className={cn("text-xs text-muted-foreground", sure && "text-destructive")}
          onClick={() => (sure ? onDiscard() : setSure(true))}
        >
          {sure ? "Delete all of it?" : "Discard"}
        </Button>
      )}
      <Button size="sm" className="ml-auto" disabled={blocked || sending} onClick={onSend}>
        {sending && <LoaderCircle aria-hidden className="motion-safe:animate-spin" />}
        {sending ? "Sending…" : total > 0 ? `Send with ${count(total, "comment")}` : "Send"}
      </Button>
    </div>
  );
}

function Choice({
  option: { title, about, icon: Icon, className },
  checked,
  disabled,
  onChoose,
}: {
  option: (typeof EVENTS)[number];
  checked: boolean;
  disabled: boolean;
  onChoose: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      disabled={disabled}
      onClick={onChoose}
      className={cn(
        "flex items-center gap-3 rounded-md border px-3 py-2 text-left outline-none transition-colors duration-150",
        "focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
        checked ? "border-primary bg-primary/8" : "border-transparent hover:bg-accent",
      )}
    >
      <Icon aria-hidden className={cn("size-4 shrink-0", className)} />
      <span className="flex flex-col">
        <span className="text-[13px] font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">{about}</span>
      </span>
    </button>
  );
}
