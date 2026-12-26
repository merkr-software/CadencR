import type { PrepareConversationParams } from "@cadencr/tab-sdk/protocol";
import { z } from "zod";

import { isSafeExternalUrl } from "@/lib/safe-url";

import type { PluginTabBrokerDeps } from "./broker-options";
import { BrokerError, toBrokerError } from "./broker-errors";
import {
  NULL_OUTCOME,
  parseParams,
  type BrokerRuntime,
  type MethodHandler,
  type MethodOutcome,
  type PageRuntime,
} from "./broker-runtime";

const PREPARE_SCOPE = "conversations:prepare";

const prepareSchema = z.strictObject({
  projectId: z.number().int().positive(),
  draft: z
    .string()
    .max(8_000)
    // `!` opens the composer in shell mode: a page prepares a message, never a command.
    .refine((draft) => !draft.trimStart().startsWith("!"), "cannot start a shell command")
    .optional(),
  ticket: z
    .strictObject({
      key: z.string().trim().min(1).max(64),
      title: z.string().trim().min(1).max(500),
      url: z.string().max(2_000).refine(isSafeExternalUrl, "must be an https: URL"),
      body: z.string().max(64_000).optional(),
    })
    .optional(),
  about: z
    .strictObject({
      kind: z.enum(["issue", "pull"]),
      repository: z.string().max(500).refine(isSafeExternalUrl, "must be an https: URL"),
      number: z.number().int().positive(),
      purpose: z.enum(["work", "review", "address", "checks"]),
    })
    .optional(),
}) satisfies z.ZodType<PrepareConversationParams>;

const openSchema = z.strictObject({ featureId: z.number().int().positive() });

/** One preparation at a time: a page calling in a loop must not open a pile of conversations. */
export function pageRuntime(
  isVisible: () => boolean,
  app: PluginTabBrokerDeps["page"],
): PageRuntime {
  let preparing = false;
  return {
    isVisible,
    prepareConversation: async (plugin, request) => {
      if (!app) throw new BrokerError("HOST_ERROR", "This page cannot open conversations here");
      if (preparing) {
        throw new BrokerError("CAPABILITY_DENIED", "A conversation is already being prepared");
      }
      preparing = true;
      try {
        await app.prepareConversation(plugin, request);
      } finally {
        preparing = false;
      }
    },
    openConversation: async (featureId) => {
      if (!app) throw new BrokerError("HOST_ERROR", "This page cannot open conversations here");
      await app.openConversation(featureId);
    },
    openSettings: () => app?.openSettings(),
  };
}

/**
 * `conversations.prepare` (docs/CUSTOM_TABS.md §11.2): opens a composer the
 * user reads, edits, then sends or cancels. The scope is checked here, on the
 * grant the service minted: no plugin token can create a conversation.
 */
async function prepareConversation(
  params: unknown,
  runtime: BrokerRuntime,
): Promise<MethodOutcome> {
  const request = parseParams(prepareSchema, params, "conversations.prepare");
  const page = await conversationPage(runtime, "conversations.prepare");
  try {
    await page.prepareConversation(runtime.plugin, request);
  } catch (error) {
    throw toBrokerError(error);
  }
  return NULL_OUTCOME;
}

/** `conversations.open`: shows a conversation the page started. */
async function openConversation(params: unknown, runtime: BrokerRuntime): Promise<MethodOutcome> {
  const { featureId } = parseParams(openSchema, params, "conversations.open");
  const page = await conversationPage(runtime, "conversations.open");
  try {
    await page.openConversation(featureId);
  } catch (error) {
    throw toBrokerError(error);
  }
  return NULL_OUTCOME;
}

async function conversationPage(runtime: BrokerRuntime, method: string): Promise<PageRuntime> {
  if (!runtime.page) {
    throw new BrokerError("CAPABILITY_DENIED", `Only a page can call ${method}`);
  }
  const { scopes } = await runtime.grant.get();
  if (!scopes.includes(PREPARE_SCOPE)) {
    throw new BrokerError(
      "PLUGIN_SCOPE_DENIED",
      `${method} needs the ${PREPARE_SCOPE} permission in tab.json`,
    );
  }
  // It takes the user elsewhere: only while they are looking at the page.
  if (!runtime.page.isVisible()) {
    throw new BrokerError("CAPABILITY_DENIED", "The page must be on screen to open a conversation");
  }
  return runtime.page;
}

/** `ui.openSettings`: the form of the page's own `configuration`, over the page. */
async function openSettings(_params: unknown, runtime: BrokerRuntime): Promise<MethodOutcome> {
  if (!runtime.page?.isVisible()) {
    throw new BrokerError("CAPABILITY_DENIED", "Only a page on screen can open its settings");
  }
  runtime.page.openSettings();
  return NULL_OUTCOME;
}

export const PAGE_METHODS: Readonly<Record<string, MethodHandler>> = {
  "conversations.prepare": prepareConversation,
  "conversations.open": openConversation,
  "ui.openSettings": openSettings,
};
