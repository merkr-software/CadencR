import { translateUi } from "@/lib/i18n/ui";
import { useEffect } from "react";
import { create } from "zustand";
import { z } from "zod";
import { readLocalJson, writeLocalJson } from "@/lib/local-json";

/**
 * Context gathered for a composer's next message, beyond its text and image
 * attachments: a long paste, an editor selection, terminal output, a pull
 * request… Each item shows as a removable chip in the composer's context tray
 * and is appended to the prompt when it is sent.
 *
 * Keyed by composer (see `composerKeyFor`) so the Editor or the Terminal can
 * add to the conversation's composer without holding a reference to it, and
 * mirrored to localStorage so a reload keeps it with the draft.
 */
export type ComposerContextKind =
  | "pasted"
  | "selection"
  | "terminal"
  | "pull_request"
  | "review"
  | "ticket";

const ITEM_SCHEMA = z.object({
  id: z.string(),
  kind: z.enum(["pasted", "selection", "terminal", "pull_request", "review", "ticket"]),
  label: z.string(),
  detail: z.string().optional(),
  /** Line metadata for the tray. The stored label and detail are sent verbatim. */
  lineCount: z.number().int().positive().optional(),
  lineRange: z
    .object({ start: z.number().int().positive(), end: z.number().int().positive() })
    .optional(),
  /** Text appended to the prompt; `language` fences it as code. */
  content: z.string(),
  language: z.string().optional(),
  /** Review comments this item carries; removed from the Git pane once it is sent. */
  commentIds: z.array(z.number()).optional(),
  /** The project it was gathered in, once the conversation moved to another before its first prompt. */
  projectId: z.number().int().optional(),
});

export type ComposerContextItem = z.infer<typeof ITEM_SCHEMA>;

const EMPTY: ComposerContextItem[] = [];
const STORAGE_PREFIX = "cadencr:composer-context:";

interface ComposerContextStore {
  items: Record<string, ComposerContextItem[]>;
  add: (key: string, item: Omit<ComposerContextItem, "id">) => void;
  /** Remove these items (by id), e.g. the ones a send just carried. */
  remove: (key: string, ...ids: string[]) => void;
  /** Its conversation leaves `projectId` for another project: remember where its items are from. */
  bindToProject: (key: string, projectId: number) => void;
  /** Load a composer's items from localStorage once; later calls are no-ops. */
  hydrate: (key: string) => void;
  /** Drops the composer altogether: its conversation was deleted. */
  clear: (key: string) => void;
}

const ITEMS_SCHEMA = z.array(ITEM_SCHEMA);

function read(key: string): ComposerContextItem[] {
  return (
    readLocalJson(STORAGE_PREFIX + key, ITEMS_SCHEMA, () =>
      translateUi(
        "conversation.composer.context.restoreError",
        "Couldn't restore the context attached to this draft; it was reset.",
      ),
    ) ?? EMPTY
  );
}

function write(key: string, items: ComposerContextItem[]): void {
  writeLocalJson(STORAGE_PREFIX + key, items.length === 0 ? null : items, () =>
    translateUi(
      "conversation.composer.context.saveError",
      "Couldn't save the attached context for after a reload",
    ),
  );
}

let nextId = 0;

export const useComposerContextStore = create<ComposerContextStore>((set, get) => ({
  items: {},
  add: (key, item) => {
    const current = get().items[key] ?? read(key);
    nextId += 1;
    const next = [...current, { ...item, id: `${Date.now()}-${nextId}` }];
    write(key, next);
    set({ items: { ...get().items, [key]: next } });
  },
  remove: (key, ...ids) => {
    const next = (get().items[key] ?? read(key)).filter((item) => !ids.includes(item.id));
    write(key, next);
    set({ items: { ...get().items, [key]: next } });
  },
  bindToProject: (key, projectId) => {
    const current = get().items[key] ?? read(key);
    if (current.every((item) => item.projectId !== undefined)) return;
    const next = current.map((item) => ({ ...item, projectId: item.projectId ?? projectId }));
    write(key, next);
    set({ items: { ...get().items, [key]: next } });
  },
  clear: (key) => {
    const { [key]: _dropped, ...items } = get().items;
    write(key, []);
    set({ items });
  },
  hydrate: (key) => {
    if (get().items[key] !== undefined) return;
    set({ items: { ...get().items, [key]: read(key) } });
  },
}));

/** A composer's items, hydrated from localStorage the first time it mounts. */
export function useComposerContextItems(key: string): ComposerContextItem[] {
  const items = useComposerContextStore((state) => state.items[key]);
  useEffect(() => {
    // Several pieces of one composer read the tray; only the first reads storage.
    if (items === undefined) useComposerContextStore.getState().hydrate(key);
  }, [items, key]);
  return items ?? EMPTY;
}

/** The composer of a conversation: one per feature (its root pane owns input). */
export function composerKeyFor(featureId: number | undefined): string {
  return `feature-${featureId ?? "new"}`;
}

/** The composer of a conversation running on another machine: one per machine and conversation. */
export function machineComposerKey(conversation: { nodeId: string; uuid: string }): string {
  return `machine-${conversation.nodeId}-${conversation.uuid}`;
}

/** Render the items as prompt text appended after the user's own words. */
export function appendComposerContext(text: string, items: ComposerContextItem[]): string {
  if (items.length === 0) return text;
  const blocks = items.map((item) => {
    // Its key and title are outside text too: the content carries them itself,
    // inside the untrusted block (`externalTicketContext`).
    if (item.kind === "ticket") return item.content;
    const heading = `**${item.label}${item.detail ? ` — ${item.detail}` : ""}**`;
    if (item.kind === "pull_request" || item.kind === "review")
      return `${heading}\n${item.content}`;
    const fence = item.content.includes("```") ? "````" : "```";
    return `${heading}\n${fence}${item.language ?? ""}\n${item.content}\n${fence}`;
  });
  return [text, ...blocks].filter((part) => part.trim().length > 0).join("\n\n");
}
