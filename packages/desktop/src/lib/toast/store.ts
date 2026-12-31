import type { ReactNode } from "react";
import { create } from "zustand";
import { toastSignature } from "./signature";
import type { ToastId, ToastOptions, ToastRecord, ToastScope, ToastTone } from "./types";

/** The exit animation (`toaster.css`), after which a closed toast leaves the list. */
export const TOAST_EXIT_MS = 160;
/** A loop of distinct failures in a hidden window must not grow the list forever. */
const MAX_TOASTS = 50;

interface ToastState {
  /** Oldest first. */
  toasts: readonly ToastRecord[];
}

/** Written through `toast` (`lib/toast`) and the functions below only. */
export const useToastStore = create<ToastState>(() => ({ toasts: [] }));

/**
 * Loading toasts the user closed, with where their work runs: the work goes on,
 * and each of its steps shows the toast again. It stays closed until the work
 * ends, whose outcome shows.
 */
const hiddenWork = new Map<ToastId, ToastScope | undefined>();
let nextId = 1;
let lastRevision = 0;

function update(change: (toasts: readonly ToastRecord[]) => readonly ToastRecord[]): void {
  useToastStore.setState(({ toasts }) => ({ toasts: change(toasts) }));
}

export function liveToasts(): readonly ToastRecord[] {
  return useToastStore.getState().toasts.filter((toast) => !toast.leaving);
}

export function showToast(tone: ToastTone, title: ReactNode, options: ToastOptions = {}): ToastId {
  const { id, ...content } = options;
  const signature = toastSignature(tone, title, options);
  const live = liveToasts();
  const current =
    id === undefined
      ? live.find((toast) => signature !== null && toast.signature === signature)
      : live.find((toast) => toast.id === id);
  const shownId = current?.id ?? id ?? nextId++;

  if (tone === "loading" && hiddenWork.has(shownId)) return shownId;
  const shownScope = current ? current.scope : hiddenWork.get(shownId);
  hiddenWork.delete(shownId);

  const record: ToastRecord = {
    ...content,
    scope: keptScope(shownScope, content.scope),
    id: shownId,
    tone,
    title,
    signature,
    // A caller's own id already says "the same toast again".
    count: current && id === undefined ? current.count + 1 : 1,
    revision: ++lastRevision,
    leaving: false,
  };
  update((toasts) =>
    current
      ? toasts.map((toast) => (toast === current ? record : toast))
      : // One still on its way out under this id gives its place up.
        [...toasts.filter((toast) => toast.id !== shownId), record].slice(-MAX_TOASTS),
  );
  return shownId;
}

/** The same object while the toast is about the same thing: its names are resolved once. */
function keptScope(current?: ToastScope, next?: ToastScope): ToastScope | undefined {
  if (next?.projectId == null && next?.featureId == null) return current;
  if (!current) return next;
  const same = (key: keyof ToastScope): boolean => (current[key] ?? null) === (next[key] ?? null);
  return same("projectId") && same("featureId") ? current : next;
}

/** Close one toast, or all of them. */
export function dismissToast(id?: ToastId): void {
  if (id === undefined) hiddenWork.clear();
  else hiddenWork.delete(id);
  leave((toast) => id === undefined || toast.id === id);
}

/** The user closed the toast: unlike `dismissToast`, its work may still be running. */
export function closeToast(id: ToastId): void {
  const toast = liveToasts().find((candidate) => candidate.id === id);
  if (!toast) return;
  if (toast.tone === "loading") hiddenWork.set(id, toast.scope);
  leave((candidate) => candidate === toast);
  toast.onDismiss?.();
}

export function closeAllToasts(): void {
  for (const toast of liveToasts()) closeToast(toast.id);
}

function leave(matches: (toast: ToastRecord) => boolean): void {
  const leaving = new Set(liveToasts().filter(matches));
  if (leaving.size === 0) return;
  const gone = new Set<ToastRecord>();
  update((toasts) =>
    toasts.map((toast) => {
      if (!leaving.has(toast)) return toast;
      const record = { ...toast, leaving: true };
      gone.add(record);
      return record;
    }),
  );
  setTimeout(() => update((toasts) => toasts.filter((toast) => !gone.has(toast))), TOAST_EXIT_MS);
}
