import { useState, type ReactElement } from "react";
import { Bot, Check, ChevronDown, LoaderCircle } from "lucide-react";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@cadencr/tab-kit";

import type { Repository } from "@/lib/repositories";
import { usePageShortcut } from "@/lib/shortcuts";
import type { Start } from "./useStart";

export interface AgentTask {
  id: string;
  title: string;
  about: string;
  onChoose: () => void;
}

/** What an agent can be asked to do about it. Each opens a draft to read before sending. */
export function AgentMenu({
  tasks,
  repository,
  start,
  busy,
  primary = false,
}: {
  /** None while what they need is being read. */
  tasks: AgentTask[];
  repository: Repository;
  start: Start;
  busy: string | null;
  /** The main thing to do on this page. */
  primary?: boolean;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const disabled = busy === "start" || tasks.length === 0;
  const keys = usePageShortcut("ask-agent", () => {
    if (!disabled) setOpen(true);
  });
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          size="sm"
          variant={primary ? "default" : "outline"}
          aria-label="Ask an agent"
          title={`Ask an agent${keys}`}
          disabled={disabled}
        >
          {busy === "start" ? (
            <LoaderCircle aria-hidden className="motion-safe:animate-spin" />
          ) : (
            <Bot aria-hidden />
          )}
          <span className="hidden @lg:inline">Ask an agent</span>
          <ChevronDown aria-hidden className={primary ? undefined : "text-muted-foreground"} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        {tasks.map(({ id, title, about, onChoose }) => (
          <DropdownMenuItem
            key={id}
            className="flex-col items-start gap-0.5 py-2"
            onSelect={onChoose}
          >
            <span className="text-[13px] font-medium">{title}</span>
            <span className="text-xs text-muted-foreground">{about}</span>
          </DropdownMenuItem>
        ))}
        {repository.projects.length > 1 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
              Project it works in
            </DropdownMenuLabel>
            {repository.projects.map(({ id, name }) => (
              <DropdownMenuItem
                key={id}
                onSelect={(event) => {
                  event.preventDefault();
                  start.chooseProject(id);
                }}
              >
                <span className="flex-1 truncate text-[13px]">{name}</span>
                {id === start.projectId && <Check aria-label="Chosen" className="text-primary" />}
              </DropdownMenuItem>
            ))}
          </>
        )}
        <p className="px-2 pt-1.5 pb-1 text-xs text-muted-foreground">
          Opens a draft you read before sending.
        </p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
