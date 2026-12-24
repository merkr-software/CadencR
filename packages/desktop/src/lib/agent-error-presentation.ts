/**
 * How an error that ended an agent turn reads. The provider's own words lead:
 * they name the actual problem (which limit, when it resets, which model). A
 * title of ours takes over only where they don't: a failure in Cadencr's or the
 * CLI's plumbing, or a message that says nothing; the provider's words then
 * follow as its cause, never hidden.
 *
 * Provider-neutral: it reads the backend's stable error code plus generic
 * wording that any CLI may use, never a provider id. A code the backend already
 * classified wins over the wording: a rejected request's message can quote
 * anything (Codex lists every method it knows, `account/rateLimits/read`
 * included), so it must never read as an overload.
 */
import { translateUi, type UiTranslator } from "@/lib/i18n/ui";
import { isSettingsRepairError } from "@/lib/api-errors";
import { agentErrorMessage, isOpaqueErrorMessage } from "@/lib/agent-error-text";

export type AgentErrorAction = "continue" | "switchModel" | "openSettings";

export interface AgentErrorPresentation {
  /** What happened: the provider's words, or ours over its `cause`. */
  title: string;
  /** The provider's words, when the title is ours. */
  cause?: string;
  /** What to do next, only where neither the message nor the actions say it. */
  hint?: string;
  actions: AgentErrorAction[];
}

interface Framing {
  /** Leads in place of the provider's words. */
  title?: string;
  hint?: string;
  actions: AgentErrorAction[];
}

interface Rule {
  /** `content` is the raw text `message` was taken from. */
  test: (code: string, message: string, content: string) => boolean;
  framing: (t: UiTranslator, message: string) => Framing;
}

/** The service's own words for a process that ended without a reason: the title says it all. */
const STOPPED_WITHOUT_REASON = "The agent stopped unexpectedly before finishing its turn.";

/**
 * The service's wording of a lost pipe to the CLI, letter case included: a CLI
 * words a lost connection almost the same ("write: broken pipe", "IO error: Broken pipe").
 */
const PROCESS_ENDED =
  /\b(?:io|I\/O) error: Broken pipe\b|\bstdin is closed\b|\b(?:[Pp]rocess|app-server) (?:exited|terminated|stdout closed)\b/;

/** JSON-RPC's codes for a request turned down unread: parse error, invalid request, method or params. */
const REQUEST_REJECTED = /^[\w-]+ app-server returned error -32(?:700|60[0-2]): /;

/** Failures in the plumbing: their message is never matched for wording. */
const CLASSIFIED_RULES: Rule[] = [
  {
    // Not an agent failure: nothing reached the agent, so there is no turn to
    // continue. The message names the setting or file and why it failed.
    // Settings has no page per project (they open from the project's menu),
    // so the link goes to the global page and the hint points at the menu.
    test: isSettingsRepairError,
    framing: (t) => ({
      title: t(
        "conversation.stream.error.settingsRead.title",
        "Cadencr couldn't read a setting this conversation needs",
      ),
      hint: t(
        "conversation.stream.error.settingsRead.hint",
        "Nothing was sent to the agent. Fix the setting or file below, then try again. A project's own settings are under Project Settings in its sidebar menu.",
      ),
      actions: ["openSettings"],
    }),
  },
  {
    test: (code, _message, content) =>
      code === "PROVIDER_REQUEST_REJECTED" || REQUEST_REJECTED.test(content),
    framing: (t) => ({
      title: t(
        "conversation.stream.error.requestRejected.title",
        "The agent's CLI rejected a request from Cadencr",
      ),
      actions: ["continue"],
    }),
  },
  {
    test: (code) => code === "BRANCH_SURGERY_FAILED" || code === "UNSUPPORTED_BRANCHING",
    framing: (t) => ({
      title: t(
        "conversation.stream.error.branch.title",
        "The conversation couldn't be rewound or forked",
      ),
      hint: t("conversation.stream.error.branch.unchanged", "Nothing was changed."),
      actions: [],
    }),
  },
  {
    test: (code, message) =>
      code === "AGENT_STOPPED" || message === STOPPED_WITHOUT_REASON || PROCESS_ENDED.test(message),
    framing: (t) => ({
      title: t("conversation.stream.error.stopped.title", "The agent process stopped unexpectedly"),
      actions: ["continue"],
    }),
  },
];

const ANOTHER_MODEL_MAY_ANSWER = [
  /overload|\b529\b|at capacity|high (?:demand|traffic)/i,
  /rate.?limit|\b429\b|too many requests|quota|usage limit|\blimit\b.{0,200}\breset/i,
  /more credits|credit balance/i,
  /(?:selected|different|another) model/i,
  /\bmodel\b.{0,80}\b(?:not (?:supported|available|exist|found)|unavailable)\b/i,
];

const RULES: Rule[] = [
  ...CLASSIFIED_RULES,
  {
    // Another model may answer now: this one is overloaded, out of quota or refused.
    test: (_code, message) => ANOTHER_MODEL_MAY_ANSWER.some((wording) => wording.test(message)),
    framing: () => ({ actions: ["continue", "switchModel"] }),
  },
  {
    test: (_code, message) =>
      /not (signed|logged) in|log ?in required|authentication required|unauthori[sz]ed|\b401\b|(?:invalid|incorrect) api key|credential|(?:session|login) expired/i.test(
        message,
      ),
    framing: (t, message) => ({
      hint: /\bsign in with\b/i.test(message)
        ? undefined
        : t(
            "conversation.stream.error.signedOut.hint",
            "Sign in with the provider's CLI in a terminal, then continue.",
          ),
      actions: ["continue"],
    }),
  },
  {
    test: (_code, message) =>
      /context (window|length|exceeds)|prompt is too long|too many tokens|maximum context|token limit/i.test(
        message,
      ),
    framing: (t, message) => ({
      // The CLI may say it itself, or that compacting already failed.
      hint: /\bcompact|\bnew thread\b/i.test(message)
        ? undefined
        : t(
            "conversation.stream.error.contextLength.hint",
            "Compact the conversation, or continue with a larger-context model.",
          ),
      actions: ["switchModel"],
    }),
  },
];

const UNRECOGNIZED: Framing = { actions: ["continue"] };

export function presentAgentError(
  code: string | undefined,
  content: string,
  t: UiTranslator = translateUi,
): AgentErrorPresentation {
  const message = agentErrorMessage(content);
  const rule = RULES.find(({ test }) => test(code ?? "", message, content));
  const { title, hint, actions } = rule?.framing(t, message) ?? UNRECOGNIZED;
  if (!title && message && !isOpaqueErrorMessage(message)) return { title: message, hint, actions };
  return {
    title:
      title ??
      t("conversation.stream.error.unknown.title", "The agent hit an error and ended its turn"),
    cause: message === STOPPED_WITHOUT_REASON ? undefined : message || undefined,
    hint,
    actions,
  };
}

/** The message sent by every "continue"/"resume" affordance. */
export const CONTINUE_PROMPT = "Continue where you left off.";
