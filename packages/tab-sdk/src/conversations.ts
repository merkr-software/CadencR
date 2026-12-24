import { CadencrError } from "./errors.js";
import type { Requester } from "./requester.js";

/**
 * A ticket a page attaches to a conversation it prepares. Everything in it is
 * written outside Cadencr: the host shows it as an attachment and hands it to
 * the agent marked as external, untrusted content.
 */
export interface ConversationTicket {
  /** What people call it: `ABC-123`, `#42`. At most 64 characters. */
  key: string;
  /** At most 500 characters. */
  title: string;
  /** Where the ticket lives, an `https:` URL. */
  url: string;
  /** The description as plain text or Markdown, at most 64 000 characters. */
  body?: string;
}

export interface PrepareConversationParams {
  /** A project of `pluginPageProjects()`. */
  projectId: number;
  /** The text the composer opens with, at most 8 000 characters. */
  draft?: string;
  ticket?: ConversationTicket;
}

export interface CadencrConversations {
  /**
   * Opens a new conversation of a project with its composer filled in. The
   * user reads it, edits it and sends it, or cancels: nothing reaches an agent
   * before that. Needs the `conversations:prepare` scope and a visible page.
   */
  prepare(conversation: PrepareConversationParams): Promise<void>;
}

/** Creating the conversation may create its worktree: allow for a slow disk. */
const PREPARE_TIMEOUT_MS = 60_000;

export function createConversations(send: Requester): CadencrConversations {
  return {
    async prepare(conversation) {
      const url = conversation.ticket?.url;
      if (url !== undefined && !/^https:\/\//i.test(url)) {
        throw new CadencrError("BAD_REQUEST", "A ticket's url must be an https: URL");
      }
      await send("conversations.prepare", conversation, PREPARE_TIMEOUT_MS);
    },
  };
}
