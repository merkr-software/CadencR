import {
  parsePromptReferences,
  type PromptReference,
} from "@/components/prompt-editor/prompt-syntax";

/**
 * Carries a prompt's reference from `promptRemarkPlugin` to `PromptReferenceLink`
 * as a link. Only a user message's URL transform lets this scheme through.
 */
export const PROMPT_REFERENCE_SCHEME = "cadencr-prompt-reference";

export interface PromptReferenceLinkData {
  reference: PromptReference;
  /** The short name, told apart from the prompt's other references. */
  label: string;
  /** The reference as the prompt holds it: what a copy yields. */
  source: string;
}

export function promptReferenceHref(source: string, label: string): string {
  return `${PROMPT_REFERENCE_SCHEME}:${new URLSearchParams({ source, label }).toString()}`;
}

export function parsePromptReferenceHref(href: string | undefined): PromptReferenceLinkData | null {
  if (!href?.startsWith(`${PROMPT_REFERENCE_SCHEME}:`)) return null;
  const params = new URLSearchParams(href.slice(PROMPT_REFERENCE_SCHEME.length + 1));
  const source = params.get("source");
  const label = params.get("label");
  if (!source || !label) return null;
  const [match] = parsePromptReferences(source, { isCommand: () => true });
  return match ? { reference: match.reference, label, source } : null;
}
