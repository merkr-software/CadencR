import type { ReactElement } from "react";
import { Bot } from "lucide-react";
import type { ForgeConversation } from "@cadencr/tab-sdk/api";
import { cn } from "@cadencr/tab-kit";

import { agentLine } from "@/agents/conversations";

/** What an agent is doing about it, or left to read. */
export function AgentChip({
  conversations,
}: {
  conversations: ForgeConversation[];
}): ReactElement | null {
  const line = agentLine(conversations);
  if (!line) return null;
  return (
    <span
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2 text-xs font-medium",
        "bg-primary/12 text-primary",
      )}
    >
      <Bot aria-hidden className={cn("size-3.5", line.live && "motion-safe:animate-pulse")} />
      {line.text}
    </span>
  );
}
