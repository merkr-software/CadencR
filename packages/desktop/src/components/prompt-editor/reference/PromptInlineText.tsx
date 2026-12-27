import { memo, useMemo, type ReactElement, type ReactNode } from "react";
import { readPromptReferences, type PromptReferenceOptions } from "../prompt-syntax";
import { PromptReferenceToken } from "./PromptReferenceToken";

/**
 * A stored prompt as text, its references drawn as tokens. It adds no element of
 * its own: the caller's element decides about newlines, clamping and ink.
 */
export const PromptInlineText = memo(function PromptInlineText({
  text,
  isCommand,
  currentProject,
}: {
  text: string;
  /** Keep it stable: a new function parses the prompt again. */
  isCommand?: PromptReferenceOptions["isCommand"];
  /** The prompt's own project name: conversations of other projects show theirs. */
  currentProject?: string;
}): ReactElement {
  const references = useMemo(
    () => readPromptReferences(text, { isCommand, currentProject }),
    [currentProject, isCommand, text],
  );
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const { reference, label, start, end } of references) {
    parts.push(
      text.slice(cursor, start),
      <PromptReferenceToken key={start} reference={reference} label={label} />,
    );
    cursor = end;
  }
  parts.push(text.slice(cursor));
  return <>{parts}</>;
});
