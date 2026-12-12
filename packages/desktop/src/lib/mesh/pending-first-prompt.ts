import { toast } from "sonner";
import { z } from "zod";
import { translateUi } from "@/lib/i18n/ui";
import { readLocalJson, writeLocalJson } from "@/lib/local-json";
import type { RuntimeSelection } from "@/shared/models";
import type { PromptDispatchOptions } from "@/lib/ws-envelope";
import { ACCESS_MODES, type AccessMode } from "@/types/access-mode";
import { parsePermissionMode, type PermissionMode } from "@/types/permission-mode";

/** The composer's session modes, applied to the new conversation before its first prompt. */
export interface FirstPromptSettings {
  permissionMode: PermissionMode;
  accessMode: AccessMode;
  thinkingEffort: string | undefined;
  /** The profile picked here: sent with the prompt when that machine has one by that name. */
  claudeProfile?: string;
  /** Fast mode was on here: turned on there when the session's model offers it. */
  fastMode?: boolean;
}

/** A conversation started on another machine: its first prompt, sent once its view binds. */
export interface PendingFirstPrompt {
  /**
   * The prompt's identity on that machine, chosen before the first attempt and
   * sent with every one: the machine stores a message once per uuid, so a
   * retry after a lost answer or a reload never runs it twice, and its
   * history tells whether it arrived.
   */
  messageUuid: string;
  text: string;
  options: Pick<PromptDispatchOptions, "attachments" | "branchSetup">;
  /** The provider and model picked in the composer, applied before the prompt. */
  selection: RuntimeSelection | null;
  settings: FirstPromptSettings;
}

/**
 * Kept on this device with the drafts (localStorage), so a window reloaded
 * between the conversation's creation and its first prompt still sends it.
 * A prompt nobody opened within a day is dropped.
 */
const STORAGE_PREFIX = "cadencr:remote-first-prompt:";
const EXPIRY_MS = 24 * 60 * 60 * 1000;

const permissionModeSchema = z.string().transform((value, context): PermissionMode => {
  const mode = parsePermissionMode(value);
  if (mode === null) {
    context.addIssue({ code: "custom", message: "Unknown permission mode" });
    return z.NEVER;
  }
  return mode;
});

const STORED_SCHEMA = z.object({
  savedAt: z.number(),
  prompt: z.object({
    // Absent from a prompt kept by an earlier build: given one when read.
    messageUuid: z.string().optional(),
    text: z.string(),
    options: z.object({
      attachments: z
        .array(
          z.object({
            base64: z.string(),
            fileName: z.string(),
            kind: z.enum(["image", "document", "text", "audio", "resource"]),
            mimeType: z.string(),
          }),
        )
        .optional(),
      branchSetup: z
        .discriminatedUnion("kind", [
          z.object({ kind: z.literal("worktree") }),
          z.object({ kind: z.literal("new_worktree"), baseBranch: z.string().nullable() }),
          z.object({ kind: z.literal("project_branch"), base: z.string().nullable() }),
        ])
        .optional(),
    }),
    selection: z.object({ providerId: z.string(), modelId: z.string() }).nullable(),
    settings: z.object({
      permissionMode: permissionModeSchema,
      accessMode: z.enum(ACCESS_MODES),
      thinkingEffort: z.string().optional(),
      claudeProfile: z.string().optional(),
      fastMode: z.boolean().optional(),
    }),
  }),
});

const pending = new Map<string, PendingFirstPrompt>();
/** Sessions whose first prompt a view is sending: never handed out twice (StrictMode effects). */
const claimed = new Set<string>();
const SAVED_AT_SCHEMA = z.object({ savedAt: z.number() });

function storageKey(sessionId: string): string {
  return STORAGE_PREFIX + sessionId;
}

function unreadableNotice(): string {
  return translateUi(
    "mesh.start.firstPromptUnreadable",
    "The first prompt kept for a conversation on another machine could not be read; it was dropped.",
  );
}

/** Hand the first prompt to the remote session (`remoteSessionId`) the view will open. */
export function stashFirstPrompt(
  sessionId: string,
  prompt: PendingFirstPrompt,
  now = Date.now(),
): void {
  pending.set(sessionId, prompt);
  claimed.delete(sessionId);
  sweepExpiredFirstPrompts(now);
  writeLocalJson(storageKey(sessionId), { savedAt: now, prompt }, notKept);
}

function notKept(): string {
  return translateUi(
    "mesh.start.firstPromptNotKept",
    "Couldn't keep the first prompt for after a reload: keep this window open until it is sent",
  );
}

/**
 * The session's first prompt, once: the view that sends it claims it (after a
 * reload too). The stored copy stays until `settleFirstPrompt`, so a reload
 * while it is being sent still finds it.
 */
export function takeFirstPrompt(sessionId: string, now = Date.now()): PendingFirstPrompt | null {
  if (claimed.has(sessionId)) return null;
  const held = pending.get(sessionId);
  pending.delete(sessionId);
  if (held) {
    claimed.add(sessionId);
    return held;
  }
  const stored = readLocalJson(storageKey(sessionId), STORED_SCHEMA, unreadableNotice);
  if (!stored) return null;
  if (now - stored.savedAt > EXPIRY_MS) {
    localStorage.removeItem(storageKey(sessionId));
    toast.info(
      translateUi(
        "mesh.start.firstPromptExpired",
        "The first prompt kept for this conversation was more than a day old, so it was not sent",
      ),
    );
    return null;
  }
  claimed.add(sessionId);
  // JSON drops `undefined`: an absent effort reads back as none picked.
  const { settings, messageUuid } = stored.prompt;
  const prompt: PendingFirstPrompt = {
    ...stored.prompt,
    messageUuid: messageUuid ?? crypto.randomUUID(),
    settings: { ...settings, thinkingEffort: settings.thinkingEffort },
  };
  // An identity given now is kept before the first attempt uses it.
  if (!messageUuid)
    writeLocalJson(storageKey(sessionId), { savedAt: stored.savedAt, prompt }, notKept);
  return prompt;
}

/**
 * Run `send` while this window holds the session's first prompt: another
 * window of this device (same storage) reading the same saved prompt waits
 * its turn instead of sending it too. Without Web Locks (an insecure remote
 * origin) only this window's claim applies.
 */
export async function withFirstPromptLock(
  sessionId: string,
  send: () => Promise<void>,
): Promise<void> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (!locks) return send();
  await locks.request(storageKey(sessionId), { ifAvailable: true }, async (lock) => {
    // Another window is sending it: its outcome settles or keeps the saved copy.
    if (lock) await send();
  });
}

/** A claimed first prompt that could not be sent nor given back: the next view sends it again. */
export function releaseFirstPrompt(sessionId: string, prompt: PendingFirstPrompt): void {
  claimed.delete(sessionId);
  pending.set(sessionId, prompt);
}

/**
 * Forget the session's first prompt: it was delivered, handed back to the
 * composer, or its conversation never opened.
 */
export function settleFirstPrompt(sessionId: string): void {
  pending.delete(sessionId);
  claimed.delete(sessionId);
  localStorage.removeItem(storageKey(sessionId));
}

/** Drop first prompts older than a day that no view took (their conversation was never opened). */
export function sweepExpiredFirstPrompts(now = Date.now()): void {
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(STORAGE_PREFIX)) continue;
    // Only the date: the prompt itself (attachments too) is read by the view that sends it.
    const stored = readLocalJson(key, SAVED_AT_SCHEMA, unreadableNotice);
    if (stored && now - stored.savedAt > EXPIRY_MS) localStorage.removeItem(key);
  }
}
