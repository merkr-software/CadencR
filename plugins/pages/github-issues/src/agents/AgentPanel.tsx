import { useState, type ReactElement } from "react";
import { ArrowUpRight, Bot, ChevronRight } from "lucide-react";
import type {
  ForgeConversation,
  ForgeConversationActivity,
  ForgeConversationPurpose,
} from "@cadencr/tab-sdk/api";
import { Button, cn } from "@cadencr/tab-kit";

import { Body } from "@/discussion/Body";
import { count } from "@/lib/text";

const PURPOSES: Record<ForgeConversationPurpose, string> = {
  work: "Work on it",
  review: "Review",
  address: "Answers to the comments",
  checks: "Fixes for the checks",
};
const ACTIVITIES: Record<ForgeConversationActivity, string> = {
  draft: "Not sent yet",
  working: "Working",
  waiting: "Needs an answer from you",
  idle: "Done",
};

/** The conversations started about it, and what each agent said of it. */
export function AgentPanel({
  conversations,
  onOpen,
  onRead,
}: {
  conversations: ForgeConversation[];
  onOpen: (featureId: number) => void;
  /** Goes to what an agent found, when there is something. */
  onRead?: () => void;
}): ReactElement {
  return (
    <ul className="flex flex-col gap-3">
      {conversations.map((conversation) => (
        <li key={conversation.feature_id} className="flex flex-col gap-1.5">
          <div className="flex items-start gap-2">
            <Bot
              aria-hidden
              className={cn(
                "mt-0.5 size-4 shrink-0 text-primary",
                conversation.activity === "working" && "motion-safe:animate-pulse",
              )}
            />
            <div className="min-w-0 flex-1 text-[13px] leading-5">
              <p className="font-medium">{PURPOSES[conversation.purpose]}</p>
              <p
                className={cn(
                  "text-xs",
                  conversation.activity === "waiting" ? "text-acc-orange" : "text-muted-foreground",
                )}
              >
                {ACTIVITIES[conversation.activity]}
              </p>
            </div>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={`Open the conversation “${conversation.title}”`}
              title={conversation.title}
              onClick={() => onOpen(conversation.feature_id)}
            >
              <ArrowUpRight aria-hidden />
            </Button>
          </div>
          {conversation.report && <Report text={conversation.report} />}
          {conversation.open_findings > 0 && onRead && (
            <Button size="xs" variant="outline" className="ml-6 self-start" onClick={onRead}>
              Read {count(conversation.open_findings, "finding")}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The agent's words on the whole of it. Short ones are simply there. */
function Report({ text }: { text: string }): ReactElement {
  const long = text.length > 280;
  const [open, setOpen] = useState(!long);
  return (
    <div className="ml-6 flex flex-col items-start gap-1">
      {long && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex items-center gap-1 rounded text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRight
            aria-hidden
            className={cn("size-3 transition-transform duration-150", open && "rotate-90")}
          />
          What it says
        </button>
      )}
      {open && <Body text={text} className="text-xs text-muted-foreground" />}
    </div>
  );
}
