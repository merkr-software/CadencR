import { useCallback, useState, type ReactElement, type ReactNode } from "react";
import { ArrowLeft, ExternalLink, Loader2, MessageSquarePlus } from "lucide-react";
import { toCadencrError, type CadencrClient } from "@cadencr/tab-sdk";
import {
  Badge,
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
} from "@cadencr/tab-kit";

import { Failure, StatusIcon, ago } from "./bits";
import type { ShortCache } from "./cache";
import { Markdown } from "./Markdown";
import { attachmentFor, draftFor } from "./prepare";
import type { Ticket, TicketDetail, TicketGroup, TicketSource } from "./ticket";
import { useLoaded, type Loaded } from "./useLoaded";
import { useMoved } from "./useMoved";
import type { ProjectLinks } from "./useProjectLinks";

export interface TicketPanelProps {
  client: CadencrClient;
  source: TicketSource;
  ticket: Ticket;
  group: TicketGroup | undefined;
  links: ProjectLinks;
  /** Tickets read lately. */
  details: ShortCache<TicketDetail>;
  /** The ticket's group is not what was listed. */
  onMoved: () => void;
  /** Narrow windows show one pane at a time. */
  onBack: () => void;
}

/** One ticket, and the way from it to a conversation. */
export function TicketPanel(props: TicketPanelProps): ReactElement {
  const { client, source, ticket, details, onMoved, onBack } = props;
  const { value: detail, loading, error, reload } = useTicketDetail(source, ticket, details);
  useMoved(error, onMoved);
  // The ticket may have changed since it was listed.
  const shown = detail ?? ticket;
  const open = useCallback((url: string) => openLink(client, url), [client]);
  return (
    <article className="flex h-full min-w-0 flex-col" aria-label={ticket.key}>
      <header className="flex flex-col gap-2 border-b border-border px-5 py-4">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Back to the list"
            className="@3xl:hidden"
            onClick={onBack}
          >
            <ArrowLeft aria-hidden />
          </Button>
          <StatusIcon status={shown.status} />
          <span>{shown.status.name}</span>
          <span className="font-mono">{ticket.key}</span>
          <Button
            size="xs"
            variant="ghost"
            className="ml-auto text-xs"
            onClick={() => open(ticket.url)}
          >
            <ExternalLink aria-hidden />
            Open in {source.name}
          </Button>
        </div>
        <h2 className="text-base leading-snug font-semibold text-balance">{shown.title}</h2>
        <Facts ticket={shown} />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {loading ? (
          <div role="status" aria-label="Loading the ticket" className="flex flex-col gap-2.5">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-11/12" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ) : error ? (
          <Failure error={error} tool={source.name} onRetry={reload} />
        ) : detail?.body.trim() ? (
          <Markdown source={detail.body} open={open} />
        ) : (
          <p className="text-[13px] text-muted-foreground">No description.</p>
        )}
      </div>
      <StartBar {...props} detail={detail} />
    </article>
  );
}

/** Arrowing down the list passes many tickets: only the one it stops on is read. */
const READ_DELAY_MS = 150;

function useTicketDetail(
  source: TicketSource,
  ticket: Ticket,
  details: ShortCache<TicketDetail>,
): Loaded<TicketDetail> {
  const load = useCallback(async () => {
    // A ticket changed since is another entry.
    const key = `${ticket.id} ${ticket.updatedAt}`;
    const known = details.get(key);
    if (known) return known;
    const detail = await source.detail(ticket);
    details.set(key, detail);
    return detail;
  }, [details, source, ticket]);
  return useLoaded(load, READ_DELAY_MS);
}

function openLink(client: CadencrClient, url: string): void {
  client.ui
    .openExternal(url)
    .catch((error: unknown) => report(client, "The link could not be opened", error));
}

function report(client: CadencrClient, title: string, error: unknown): void {
  void client.ui.toast({ title, description: toCadencrError(error).message, variant: "error" });
}

function Facts({ ticket }: { ticket: Ticket | TicketDetail }): ReactElement {
  const facts: [string, ReactNode][] = [
    ["Assignee", ticket.assignee ?? "Nobody"],
    ...(ticket.priority ? [["Priority", ticket.priority] as [string, ReactNode]] : []),
    ...("reporter" in ticket && ticket.reporter
      ? [["Reporter", ticket.reporter] as [string, ReactNode]]
      : []),
    ["Updated", ago(ticket.updatedAt)],
  ];
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
      {facts.map(([name, value]) => (
        <span key={name}>
          <span className="text-muted-foreground">{name} </span>
          {value}
        </span>
      ))}
      {ticket.labels.map((label) => (
        <Badge key={label} variant="secondary" className="text-[11px] font-normal">
          {label}
        </Badge>
      ))}
    </div>
  );
}

/** Where to work on it, and the button. Cadencr opens a composer: nothing is sent from here. */
function StartBar({
  client,
  source,
  ticket,
  group,
  links,
  detail,
}: TicketPanelProps & { detail: TicketDetail | null }): ReactElement {
  const [starting, setStarting] = useState(false);
  const projectId = links.projectFor(group, ticket.groupId);
  const start = async (): Promise<void> => {
    if (projectId === null || !detail) return;
    setStarting(true);
    try {
      await client.conversations.prepare({
        projectId,
        draft: draftFor(detail),
        ticket: attachmentFor(detail),
      });
    } catch (error) {
      report(client, "The conversation could not be prepared", error);
    } finally {
      setStarting(false);
    }
  };
  const choose = (id: number): void => {
    links
      .link(ticket.groupId, id)
      .catch((error: unknown) => report(client, "The project could not be remembered", error));
  };
  const place = group?.name ?? `this ${source.groupLabel}`;
  return (
    <footer className="flex flex-wrap items-center gap-3 border-t border-border px-5 py-3">
      <div className="min-w-0 flex-1 text-xs text-muted-foreground">
        {links.error ? (
          <span role="alert" className="text-destructive">
            {links.error}{" "}
            <Button size="xs" variant="link" className="px-0" onClick={links.reload}>
              Try again
            </Button>
          </span>
        ) : links.projects?.length === 0 ? (
          "Add a project to Cadencr to start a conversation."
        ) : projectId === null ? (
          `Choose once where to work on ${place}.`
        ) : (
          "Opens a draft you review before sending."
        )}
      </div>
      <Select
        value={projectId === null ? "" : String(projectId)}
        onValueChange={(value) => choose(Number(value))}
        disabled={!links.projects?.length || starting}
      >
        <SelectTrigger size="sm" aria-label="Cadencr project" className="max-w-52 text-xs">
          <SelectValue placeholder={links.projects ? "Choose a project" : "Loading projects…"} />
        </SelectTrigger>
        <SelectContent>
          {links.projects?.map((project) => (
            <SelectItem key={project.id} value={String(project.id)}>
              {project.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        size="sm"
        disabled={projectId === null || !detail || starting}
        onClick={() => void start()}
      >
        {starting ? (
          <Loader2 aria-hidden className="motion-safe:animate-spin" />
        ) : (
          <MessageSquarePlus aria-hidden />
        )}
        {starting ? "Opening…" : "Start a conversation"}
      </Button>
    </footer>
  );
}
