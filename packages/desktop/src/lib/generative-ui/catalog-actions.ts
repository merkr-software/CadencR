import { z } from "zod";
import { optional, text } from "@/lib/generative-ui/catalog-components";
import { hasControlCharacter } from "@/lib/generative-ui/json-safety";

/**
 * The only actions a `cadencr-ui` spec may bind, besides json-render's local
 * state actions. Each one runs from a user gesture only (a click or Enter),
 * after its params pass these schemas. `submit` sends the widget's state to
 * the agent and locks the widget; a terminal command always asks first.
 */
export const submitParams = z.object({
  button: optional(text(100).min(1)),
});

export const openFileParams = z.object({
  path: text(1_024).min(1),
  line: optional(z.number().int().min(1)),
  column: optional(z.number().int().min(1)),
});

// One visible line: a newline would run it from "Paste only", and escape
// sequences would rewrite the prompt out of the confirmation's sight.
export const sendToTerminalParams = z.object({
  command: text(2_000)
    .min(1)
    .refine((command) => !hasControlCharacter(command), "one line, no control characters"),
});

export const copyParams = z.object({
  text: text(100_000).min(1),
});

export const uiActions = {
  submit: {
    params: submitParams,
    description:
      'Send the whole widget `state` to you as the user\'s answer and lock the widget, which keeps showing the answers. With several submit buttons, name the pressed one: `{ "button": "approve" }`.',
  },
  openFile: {
    params: openFileParams,
    description: "Open a workspace file (optionally at a line) in CadencR's editor.",
  },
  sendToTerminal: {
    params: sendToTerminalParams,
    description:
      "Offer a shell command for the integrated terminal. The user always confirms it first.",
  },
  copy: {
    params: copyParams,
    description: "Copy text to the clipboard.",
  },
} as const;

/** json-render's built-in actions that only touch the widget's own state. */
export const LOCAL_STATE_ACTIONS = ["setState", "pushState", "removeState"] as const;

export const ALLOWED_ACTIONS: ReadonlySet<string> = new Set<string>([
  ...LOCAL_STATE_ACTIONS,
  ...Object.keys(uiActions),
]);
export const LOCAL_ACTIONS: ReadonlySet<string> = new Set<string>(LOCAL_STATE_ACTIONS);
