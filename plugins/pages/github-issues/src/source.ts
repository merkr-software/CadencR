import { toCadencrError } from "@cadencr/tab-sdk";
import { GitHost, pluginPageIssue, pluginPageIssues, type PluginIssue } from "@cadencr/tab-sdk/api";
import { readProjects } from "@shared/projects";
import {
  TicketError,
  type StatusFilter,
  type Ticket,
  type TicketDetail,
  type TicketErrorKind,
  type TicketGroup,
  type TicketPage,
  type TicketQuery,
  type TicketSource,
} from "@shared/ticket";

const STATES = { open: "open", done: "closed", all: "all" } as const satisfies Record<
  StatusFilter,
  string
>;

const KINDS: Record<string, TicketErrorKind> = {
  ISSUES_NOT_CONNECTED: "not-connected",
  ISSUES_AUTH_REJECTED: "refused",
  ISSUES_RATE_LIMITED: "rate-limited",
  ISSUES_REPOSITORY_CHANGED: "moved",
  ISSUES_NOT_FOUND: "not-found",
  ISSUES_NO_REPOSITORY: "not-found",
  ISSUES_UNSUPPORTED_HOST: "not-found",
};
/** GitHub counts searches by the minute. */
const RATE_LIMIT_WAIT_MS = 60_000;

/** The repositories of the user's projects, read with the GitHub account Cadencr uses. */
export class GitHubSource implements TicketSource {
  readonly name = "GitHub";
  readonly groupLabel = "repository";
  readonly allGroups = false;

  async groups(): Promise<TicketGroup[]> {
    const projects = await answered(readProjects());
    const groups = projects.flatMap(({ id, name, repository }) =>
      repository?.host === GitHost.GitHub
        ? [
            {
              id: groupIdOf({ project_id: id, repository: repository.web_url }),
              name: repository.full_name,
              project: name,
              projectId: id,
            },
          ]
        : [],
    );
    // Two projects can be the same repository: say which is which.
    const count = (name: string): number => groups.filter((group) => group.name === name).length;
    return groups.map(({ project, ...group }) =>
      count(group.name) > 1 ? { ...group, name: `${group.name} (${project})` } : group,
    );
  }

  async list(query: TicketQuery, cursor: string | null): Promise<TicketPage> {
    const { groupId } = query;
    if (!groupId) return { tickets: [], next: null };
    const page = await answered(
      pluginPageIssues({
        ...placeOf(groupId),
        state: STATES[query.status],
        ...(cursor ? { cursor } : {}),
        ...(query.mine ? { assigned_to_me: true } : {}),
        ...(query.text ? { search: query.text } : {}),
      }),
    );
    return {
      tickets: page.issues.map((issue) => ticketOf(issue, groupId)),
      next: page.next_cursor ?? null,
    };
  }

  async detail(ticket: Ticket): Promise<TicketDetail> {
    const issue = await answered(
      pluginPageIssue(Number(ticket.key.slice(1)), placeOf(ticket.groupId)),
    );
    return {
      ...ticketOf(issue, ticket.groupId),
      body: issue.body_markdown,
      reporter: issue.author?.login ?? null,
      createdAt: issue.created_at,
    };
  }
}

/** A project and the repository it had when listed: the service refuses another. */
interface Place {
  project_id: number;
  repository: string;
}

const groupIdOf = ({ project_id, repository }: Place): string => `${project_id} ${repository}`;

function placeOf(groupId: string): Place {
  const [id = "", repository = ""] = groupId.split(" ", 2);
  return { project_id: Number(id), repository };
}

function ticketOf(issue: PluginIssue, groupId: string): Ticket {
  const open = issue.state === "open";
  return {
    id: issue.url,
    key: `#${issue.number}`,
    title: issue.title,
    url: issue.url,
    status: open ? { name: "Open", tone: "todo" } : { name: "Closed", tone: "done" },
    assignee: issue.assignees.map((user) => user.login).join(", ") || null,
    priority: null,
    labels: issue.labels.map((label) => label.name),
    updatedAt: issue.updated_at,
    groupId,
  };
}

async function answered<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    const { code, message } = toCadencrError(error);
    const kind = KINDS[code] ?? "unavailable";
    const wait = kind === "rate-limited" ? Date.now() + RATE_LIMIT_WAIT_MS : null;
    throw new TicketError(kind, message, wait);
  }
}
