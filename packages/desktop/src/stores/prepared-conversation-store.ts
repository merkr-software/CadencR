import { create } from "zustand";
import { z } from "zod";

import { translateUi } from "@/lib/i18n/ui";
import { readLocalJson, writeLocalJson } from "@/lib/local-json";

const PREPARED_SCHEMA = z.object({
  /** The page that prepared it, where Cancel goes back to. */
  pluginId: z.string(),
  pageName: z.string(),
  projectId: z.number().int(),
});

/** A conversation a page opened for the user, not sent yet. */
export type PreparedConversation = z.infer<typeof PREPARED_SCHEMA>;

const STORAGE_KEY = "cadencr:prepared-conversations";
const RECORDS_SCHEMA = z.record(z.string(), PREPARED_SCHEMA);
type Records = Readonly<Record<string, PreparedConversation>>;

function read(): Records {
  if (typeof window === "undefined") return {};
  return (
    readLocalJson(STORAGE_KEY, RECORDS_SCHEMA, () =>
      translateUi(
        "customPages.prepared.restoreError",
        "Couldn't restore which conversations a page prepared.",
      ),
    ) ?? {}
  );
}

function write(records: Records): void {
  writeLocalJson(STORAGE_KEY, Object.keys(records).length === 0 ? null : records, () =>
    translateUi(
      "customPages.prepared.saveError",
      "Couldn't remember that a page prepared this conversation after a reload",
    ),
  );
}

interface PreparedConversationStore {
  /** By conversation id. Kept across a reload, like the draft it goes with. */
  records: Records;
  add: (featureId: number, prepared: PreparedConversation) => void;
  /** It was sent, or cancelled. */
  forget: (featureId: number) => void;
}

export const usePreparedConversationStore = create<PreparedConversationStore>((set, get) => ({
  records: read(),
  add: (featureId, prepared) => {
    const records = { ...get().records, [featureId]: prepared };
    write(records);
    set({ records });
  },
  forget: (featureId) => {
    const { [featureId]: removed, ...records } = get().records;
    if (!removed) return;
    write(records);
    set({ records });
  },
}));
