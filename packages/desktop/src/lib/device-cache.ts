import type { z } from "zod";
import { readLocalJson, writeLocalJson } from "./local-json";
import { LruCache } from "./lru-cache";

/** Entries learned in a burst (a conversation opening) are saved in one write. */
const SAVE_DELAY_MS = 2000;

interface DeviceCacheOptions<V, Row> {
  storageKey: string;
  /** Most recently used entries kept; older ones are learned again when needed. */
  maxEntries: number;
  rowSchema: z.ZodType<Row>;
  toRow: (key: string, value: V) => Row;
  fromRow: (row: Row) => [key: string, value: V];
  /** Shown when what was saved could not be read, and was dropped. */
  resetNotice: () => string;
  /** Shown when saving failed (a full quota): the entries still serve this session. */
  saveFailure: () => string;
  /** Entries left out of the save. */
  isSaved?: (key: string) => boolean;
}

/**
 * Small facts learned while the app runs (the size an image or a visual takes)
 * and kept on this device, so a conversation reopened after a restart lays out
 * right from its first frame.
 */
export class DeviceCache<V, Row> {
  private entries: LruCache<V> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private savesBeforeHide = false;
  /** Set once a save failed: the entries still work for the session, unsaved. */
  private saveDisabled = false;

  constructor(private readonly options: DeviceCacheOptions<V, Row>) {}

  get(key: string): V | undefined {
    return this.loaded().get(key);
  }

  set(key: string, value: V): void {
    this.loaded().set(key, value);
    this.scheduleSave(key);
  }

  /** Drops `key`; returns whether it was there. */
  delete(key: string): boolean {
    const deleted = this.loaded().delete(key);
    if (deleted) this.scheduleSave(key);
    return deleted;
  }

  private loaded(): LruCache<V> {
    if (this.entries) return this.entries;
    const { storageKey, maxEntries, rowSchema, fromRow, resetNotice } = this.options;
    const entries = new LruCache<V>(maxEntries);
    this.entries = entries;
    for (const row of readLocalJson(storageKey, rowSchema.array(), resetNotice) ?? []) {
      entries.set(...fromRow(row));
    }
    return entries;
  }

  private isSaved(key: string): boolean {
    return this.options.isSaved?.(key) ?? true;
  }

  private scheduleSave(key: string): void {
    if (!this.isSaved(key) || this.saveDisabled || this.saveTimer !== null) return;
    if (!this.savesBeforeHide) {
      this.savesBeforeHide = true;
      // A window closing or reloading saves what the delay still held. An iOS
      // home-screen app killed from the switcher often gets no `pagehide`.
      window.addEventListener("pagehide", this.savePending);
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") this.savePending();
      });
    }
    this.saveTimer = setTimeout(this.savePending, SAVE_DELAY_MS);
  }

  private readonly savePending = (): void => {
    if (this.saveTimer === null) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const { storageKey, toRow, saveFailure } = this.options;
    const rows: Row[] = [];
    for (const [key, value] of this.loaded().entries()) {
      if (this.isSaved(key)) rows.push(toRow(key, value));
    }
    this.saveDisabled = !writeLocalJson(storageKey, rows, saveFailure);
  };
}

/**
 * A short stand-in for a long text used as a cache's key (32-bit FNV-1a and the
 * length), not for security: a collision must only cost a wrong guess.
 */
export function textDigest(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  }
  return `${text.length}:${(hash >>> 0).toString(36)}`;
}
