import type { PromptCommandTriggerChar } from "@/lib/prompt-command-policy";

/** Stands for one reference node in the text of an editor line. */
export const PROMPT_REFERENCE_ATOM = "\uFFFC";

export interface FileReference {
  kind: "file";
  path: string;
  isDir: boolean;
  line?: number;
  col?: number;
}

export interface ConversationReference {
  kind: "conversation";
  featureId: number;
  /** As written in the prompt: "project / title". */
  label: string;
}

export interface CommandReference {
  kind: "command";
  name: string;
  trigger: PromptCommandTriggerChar;
}

export type PromptReference = FileReference | ConversationReference | CommandReference;

export interface PromptRange {
  start: number;
  /** Exclusive. */
  end: number;
}

export interface PromptReferenceMatch extends PromptRange {
  reference: PromptReference;
  /** Exactly `text.slice(start, end)`. */
  raw: string;
}

export interface PromptReferenceOptions {
  /**
   * Whether `name` is a command of this composer. Without it, only a `/name` at
   * the very start of the prompt counts.
   */
  isCommand?: (name: string, trigger: PromptCommandTriggerChar, atPromptStart: boolean) => boolean;
}
