import { z } from "zod";
import { create } from "zustand";
import { translateUi } from "@/lib/i18n/ui";
import { readLocalJson, writeLocalJson } from "@/lib/local-json";

/**
 * Delivered launches whose missing first prompt the user dismissed on this
 * device. The queue keeps them as they are (they were delivered); only this
 * sidebar stops showing them. The queue lists them for a day.
 */
const STORAGE_KEY = "cadencr:dismissed-launches";

function unreadable(): string {
  return translateUi(
    "mesh.queue.dismissedUnreadable",
    "The launches dismissed on this device could not be read; they show again",
  );
}

function notKept(): string {
  return translateUi(
    "mesh.queue.dismissedNotKept",
    "Couldn't keep this dismissal on this device: the launch may show again after a reload",
  );
}

function read(): ReadonlySet<string> {
  return new Set(readLocalJson(STORAGE_KEY, z.array(z.string()), unreadable) ?? []);
}

export const useDismissedLaunchesStore = create<{ dismissed: ReadonlySet<string> }>(() => ({
  dismissed: read(),
}));

export function dismissLaunch(uuid: string): void {
  const next = new Set(useDismissedLaunchesStore.getState().dismissed);
  next.add(uuid);
  writeLocalJson(STORAGE_KEY, [...next], notKept);
  useDismissedLaunchesStore.setState({ dismissed: next });
}

/** Forget dismissals of launches the queue no longer lists. */
export function pruneDismissedLaunches(listed: readonly { uuid: string }[]): void {
  const { dismissed } = useDismissedLaunchesStore.getState();
  if (dismissed.size === 0) return;
  const stillListed = new Set(listed.map((launch) => launch.uuid));
  const kept = new Set([...dismissed].filter((uuid) => stillListed.has(uuid)));
  if (kept.size === dismissed.size) return;
  writeLocalJson(STORAGE_KEY, kept.size > 0 ? [...kept] : null, notKept);
  useDismissedLaunchesStore.setState({ dismissed: kept });
}
