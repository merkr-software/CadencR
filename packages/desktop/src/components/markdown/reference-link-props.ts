import { PROMPT_SOURCE_ATTR } from "@/lib/selection-to-markdown";

export const CONVERSATION_LINK_CLASS =
  "rounded-sm font-semibold text-[var(--chip-fuchsia-fg)] underline decoration-[var(--chip-fuchsia-fg)]/50 underline-offset-2 hover:bg-[var(--chip-fuchsia-bg)]/15 hover:decoration-[var(--chip-fuchsia-fg)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary";

/**
 * How a reference link looks. One in a user message (`source` set) wraps the
 * composer's token and carries what a copy yields; elsewhere it is a text link.
 */
export function referenceLinkProps(
  source: string | undefined,
  textLinkClass: string,
): { className: string; [PROMPT_SOURCE_ATTR]?: string } {
  return source === undefined
    ? { className: textLinkClass }
    : { className: "prompt-reference-link", [PROMPT_SOURCE_ATTR]: source };
}
