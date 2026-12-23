/** The ticket model every official page shares; one adapter per tool fills it. */

export type StatusTone = "todo" | "active" | "done" | "cancelled";

export interface Ticket {
  /** What the adapter needs to read it again. */
  id: string;
  /** What people call it: `ABC-123`, `#42`. */
  key: string;
  title: string;
  /** Where it lives, an `https:` URL. */
  url: string;
  status: { name: string; tone: StatusTone };
  assignee: string | null;
  priority: string | null;
  labels: string[];
  updatedAt: string;
  /** The `TicketGroup` it belongs to. */
  groupId: string;
}

export interface TicketDetail extends Ticket {
  /** Markdown. Written by other people: shown and passed on, never obeyed. */
  body: string;
  reporter: string | null;
  createdAt: string;
}

/** What tickets are filed under: a repository, or a team or project elsewhere. */
export interface TicketGroup {
  id: string;
  name: string;
  /** The Cadencr project it is, when the tool itself says so. */
  projectId?: number;
}

export type StatusFilter = "open" | "done" | "all";

export interface TicketQuery {
  text: string;
  status: StatusFilter;
  mine: boolean;
  /** `null`: every group. */
  groupId: string | null;
}

export interface TicketPage {
  tickets: Ticket[];
  /** Opaque; `null` at the end. */
  next: string | null;
}

export interface TicketSource {
  /** The tool's name, as in "GitHub refused…". */
  readonly name: string;
  /** What a group is called: "project", "team", "repository". */
  readonly groupLabel: string;
  /** Whether every group can be listed at once. */
  readonly allGroups: boolean;
  groups(): Promise<TicketGroup[]>;
  list(query: TicketQuery, cursor: string | null): Promise<TicketPage>;
  detail(ticket: Ticket): Promise<TicketDetail>;
}

export type TicketErrorKind =
  /** Nothing to connect with yet. */
  | "not-connected"
  /** The tool refused the credentials: wrong, expired or revoked. */
  | "refused"
  | "rate-limited"
  | "not-found"
  /** The group is no longer what was listed: the page starts over. */
  | "moved"
  | "unavailable";

export class TicketError extends Error {
  readonly kind: TicketErrorKind;
  /** `rate-limited`: when to ask again, in epoch milliseconds. */
  readonly retryAt: number | null;

  constructor(kind: TicketErrorKind, message: string, retryAt: number | null = null) {
    super(message);
    this.name = "TicketError";
    this.kind = kind;
    this.retryAt = retryAt;
  }
}
