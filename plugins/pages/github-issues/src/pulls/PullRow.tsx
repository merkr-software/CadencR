import { memo, type ReactElement } from "react";
import { MessageSquare } from "lucide-react";
import type { ForgeConversation, PluginPullReviewer } from "@cadencr/tab-sdk/api";
import { cn } from "@cadencr/tab-kit";

import { SUBJECT } from "@/lib/morph";
import { count } from "@/lib/text";
import { ago, exactly } from "@/lib/time";
import { AgentChip } from "@/ui/AgentChip";
import { Avatar } from "@/ui/Avatar";
import { ChecksMark, DiffSize, Label } from "@/ui/marks";
import type { ListedPull } from "./queries";
import { statusOf, type Tone } from "./status";

export const TONES: Record<Tone, string> = {
  you: "text-acc-orange",
  bad: "text-destructive",
  good: "text-acc-green",
  busy: "text-acc-yellow",
  calm: "text-muted-foreground",
};

const SHOWN_LABELS = 2;

export interface PullRowProps {
  item: ListedPull;
  /** Where it is, when the list covers several repositories. */
  showRepository: boolean;
  conversations: ForgeConversation[];
  /** It was opened last: its title travels to and from the opened page. */
  named: boolean;
  onOpen: (item: ListedPull) => void;
}

export const PullRow = memo(function PullRow({
  item,
  showRepository,
  conversations,
  named,
  onOpen,
}: PullRowProps): ReactElement {
  const { pull, repository } = item;
  const status = statusOf(pull);
  return (
    <button
      type="button"
      data-row
      data-last={named || undefined}
      onClick={() => onOpen(item)}
      className={cn(
        "flex w-full items-center gap-3 px-4 py-3 text-left outline-none first:rounded-t-lg last:rounded-b-lg",
        "transition-colors duration-150 hover:bg-accent/60",
        "focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
      )}
    >
      <Avatar user={pull.author} size="lg" />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-center gap-2">
          <span
            className="truncate text-sm leading-5 font-medium"
            style={named ? SUBJECT : undefined}
          >
            {pull.title}
          </span>
          <span className="hidden items-center gap-1.5 @5xl:flex">
            {pull.labels.slice(0, SHOWN_LABELS).map((label) => (
              <Label key={label.name} label={label} />
            ))}
            {pull.labels.length > SHOWN_LABELS && (
              <span className="text-[11px] text-muted-foreground">
                +{pull.labels.length - SHOWN_LABELS}
              </span>
            )}
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-2 overflow-hidden text-xs text-muted-foreground">
          <span className={cn("max-w-full shrink-0 truncate font-medium", TONES[status.tone])}>
            {status.text}
          </span>
          <span className="truncate">
            {showRepository ? `${repository.name} ` : ""}#{pull.number}
            {pull.author && !pull.viewer.is_author ? ` by ${pull.author.login}` : ""}
          </span>
          <time dateTime={pull.updated_at} title={exactly(pull.updated_at)} className="shrink-0">
            {ago(pull.updated_at)}
          </time>
        </span>
      </span>
      <AgentChip conversations={conversations} />
      <span className="hidden @4xl:block">
        <Reviewers reviewers={pull.reviewers} />
      </span>
      <span className="hidden w-12 justify-end @xl:flex">
        {pull.comments > 0 && (
          <span
            title={count(pull.comments, "comment")}
            className="inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums"
          >
            <MessageSquare aria-hidden className="size-3.5" />
            {pull.comments}
          </span>
        )}
      </span>
      <DiffSize
        additions={pull.additions}
        deletions={pull.deletions}
        className="hidden w-24 justify-end @3xl:inline-flex"
      />
      <span className="flex w-4 shrink-0 justify-end">
        <ChecksMark state={pull.checks} />
      </span>
    </button>
  );
});

const DECISIONS: Record<PluginPullReviewer["decision"], { name: string; ring: string }> = {
  approved: { name: "approved", ring: "ring-acc-green" },
  changes_requested: { name: "asked for changes", ring: "ring-acc-orange" },
  commented: { name: "commented", ring: "ring-border" },
  pending: { name: "has not answered yet", ring: "ring-border" },
};

/** Who reviews it. Their ring says what they decided; the tooltip says it in words. */
function Reviewers({ reviewers }: { reviewers: PluginPullReviewer[] }): ReactElement {
  return (
    <span className="flex w-20 justify-end gap-1.5">
      {reviewers.slice(0, 3).map(({ user, decision }) => (
        <span
          key={user.login}
          title={`${user.login} ${DECISIONS[decision].name}`}
          className={cn(
            "flex rounded-full ring-1 ring-offset-1 ring-offset-background",
            DECISIONS[decision].ring,
          )}
        >
          <Avatar user={user} size="sm" />
        </span>
      ))}
    </span>
  );
}
