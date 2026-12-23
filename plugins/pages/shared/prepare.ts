import type { ConversationTicket } from "@cadencr/tab-sdk";

import type { TicketDetail } from "./ticket";

/** Cadencr refuses a longer attachment: what is left out is said, with where to read it. */
const MAX_BODY = 60_000;
const MAX_TITLE = 500;

/**
 * The first message. Nothing the ticket's authors wrote goes in it, only the
 * key: their text travels in the attached ticket, marked as external.
 */
export function draftFor(ticket: TicketDetail): string {
  return `Work on ${ticket.key}. Read the attached ticket and the code it is about, then propose a plan before changing anything.`;
}

export function attachmentFor(ticket: TicketDetail): ConversationTicket {
  const facts = [
    `Status: ${ticket.status.name}`,
    ...(ticket.priority ? [`Priority: ${ticket.priority}`] : []),
    ...(ticket.labels.length ? [`Labels: ${ticket.labels.join(", ")}`] : []),
    ...(ticket.reporter ? [`Reported by: ${ticket.reporter}`] : []),
  ].join("\n");
  const body = ticket.body.trim();
  const cut = body.length > MAX_BODY;
  return {
    key: ticket.key.slice(0, 64),
    title: ticket.title.trim().slice(0, MAX_TITLE) || ticket.key,
    url: ticket.url,
    body: `${facts}\n\n${cut ? `${body.slice(0, MAX_BODY)}\n\n[Cut here: the full text is at ${ticket.url}]` : body}`,
  };
}
