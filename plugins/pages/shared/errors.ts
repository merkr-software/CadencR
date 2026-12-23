import { toCadencrError } from "@cadencr/tab-sdk";

import { TicketError } from "./ticket";

export function asTicketError(error: unknown): TicketError {
  if (error instanceof TicketError) return error;
  return new TicketError("unavailable", toCadencrError(error).message);
}
