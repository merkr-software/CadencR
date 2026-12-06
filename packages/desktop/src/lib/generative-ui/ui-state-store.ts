import type { StateModel, StateStore } from "@json-render/core";
import { create } from "zustand";
import { getAtPointer, setAtPointer } from "@/lib/generative-ui/json-safety";

/**
 * What the user typed or chose in each settled `cadencr-ui` widget, kept
 * outside the transcript's React tree: Virtuoso drops a row scrolled away
 * and the markdown tree cache rebuilds it later, so the widget's own state
 * would otherwise reset. Drafts are keyed by `widgetKey()`; the least
 * recently used go first past `MAX_DRAFTS`. A widget's answer is not a
 * draft: the transcript holds it (see `ui-submission.ts`), `AgentSession`
 * mirrors each conversation's answers into `submissions` with
 * `syncScopeSubmissions()`, and nothing evicts them, so the lock survives a
 * reload and shows on every device.
 */
export interface WidgetSubmission {
  /** The answer message's identity, stable from the live echo to the stored row. */
  messageUuid: string;
  button: string | null;
  /** The state it sent: the locked widget shows these values. */
  state: StateModel;
  /** When it was sent, as the transcript stores it (UTC), when it knows. */
  sentAt: string | null;
  /**
   * `failed` (refused, undelivered) and `unknown` (no receipt came) unlock
   * the widget so the user can send it again.
   */
  delivery: "sending" | "sent" | "failed" | "unknown";
  /** Which of the widget's answers this is (0 first): the next one names `attempt + 1`. */
  attempt: number;
}

interface DraftEntry {
  state: StateModel;
  touchedAt: number;
}

interface GenerativeUiState {
  widgets: Record<string, DraftEntry>;
  /** Each conversation's answers (by scope), then by `widgetHash()`. */
  submissions: Record<string, Record<string, WidgetSubmission>>;
}

const MAX_DRAFTS = 200;
const DETACHED = "detached";

export const useGenerativeUiStore = create<GenerativeUiState>()(() => ({
  widgets: {},
  submissions: {},
}));

function evictOldest(widgets: Record<string, DraftEntry>): Record<string, DraftEntry> {
  const keys = Object.keys(widgets);
  if (keys.length <= MAX_DRAFTS) return widgets;
  const keep = keys
    .sort((a, b) => widgets[b].touchedAt - widgets[a].touchedAt)
    .slice(0, MAX_DRAFTS);
  return Object.fromEntries(keep.map((key) => [key, widgets[key]]));
}

function sameSubmission(a: WidgetSubmission, b: WidgetSubmission): boolean {
  // An older page loading renumbers the latest answer: the next one must not
  // reuse the identity of an answer it now knows about.
  return a.messageUuid === b.messageUuid && a.delivery === b.delivery && a.attempt === b.attempt;
}

/**
 * Mirrors a conversation's answers (`collectUiSubmissions()`, by widget
 * hash): a new or redelivered answer locks its widget, and one gone from
 * the transcript (a rewind) unlocks it. Unchanged answers keep their
 * objects, so their widgets do not re-render.
 */
export function syncScopeSubmissions(
  scope: string,
  submissions: ReadonlyMap<string, WidgetSubmission>,
): void {
  useGenerativeUiStore.setState((current) => {
    const previous = current.submissions[scope] ?? {};
    let changed = Object.keys(previous).length !== submissions.size;
    const next: Record<string, WidgetSubmission> = {};
    for (const [hash, submission] of submissions) {
      const kept = previous[hash];
      if (kept && sameSubmission(kept, submission)) {
        next[hash] = kept;
      } else {
        next[hash] = submission;
        changed = true;
      }
    }
    return changed ? { submissions: { ...current.submissions, [scope]: next } } : current;
  });
}

function submissionOf(
  state: GenerativeUiState,
  scope: string | null,
  hash: string,
): WidgetSubmission | null {
  return state.submissions[scope ?? DETACHED]?.[hash] ?? null;
}

/**
 * Settles once the transcript holds the answer `messageUuid` for the widget
 * (the service's echo, mirrored in by `syncScopeSubmissions()`). Start it
 * before sending, so a fast echo is not missed, then `startTimeout()` once
 * the prompt is on its way: a prompt the service refused never echoes.
 * `cancel` stops it when the send itself failed.
 */
export function waitForWidgetSubmission(
  scope: string | null,
  hash: string,
  messageUuid: string,
): {
  promise: Promise<void>;
  startTimeout: (ms: number, message: string) => void;
  cancel: () => void;
} {
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe = (): void => {};
  let fail = (_error: Error): void => {};
  const stop = (): void => {
    settled = true;
    clearTimeout(timer);
    unsubscribe();
  };
  const promise = new Promise<void>((resolve, reject) => {
    const echoed = (state: GenerativeUiState): boolean =>
      submissionOf(state, scope, hash)?.messageUuid === messageUuid;
    fail = (error) => {
      stop();
      reject(error);
    };
    if (echoed(useGenerativeUiStore.getState())) {
      stop();
      resolve();
      return;
    }
    unsubscribe = useGenerativeUiStore.subscribe((state) => {
      if (!echoed(state)) return;
      stop();
      resolve();
    });
  });
  return {
    promise,
    startTimeout: (ms, message) => {
      if (!settled) timer = setTimeout(() => fail(new Error(message)), ms);
    },
    cancel: stop,
  };
}

/** The attempt number of the widget's next answer (see `uiSubmissionMessageUuid()`). */
export function nextSubmissionAttempt(scope: string | null, hash: string): number {
  return (submissionOf(useGenerativeUiStore.getState(), scope, hash)?.attempt ?? -1) + 1;
}

/** The answer that locks a widget: one that reached, or is reaching, the agent. */
export function lockingSubmission(submission: WidgetSubmission | null): WidgetSubmission | null {
  return submission?.delivery === "sending" || submission?.delivery === "sent" ? submission : null;
}

/** The widget's answer in its conversation's transcript, if any (`null` while it streams). */
export function useWidgetSubmission(
  scope: string | null,
  hash: string | null,
): WidgetSubmission | null {
  return useGenerativeUiStore((s) => (hash === null ? null : submissionOf(s, scope, hash)));
}

interface StoreBackend {
  read: () => StateModel;
  write: (next: StateModel) => void;
  subscribe: (listener: () => void) => () => void;
}

/** json-render's `StateStore` over `backend`, writing through the prototype-safe pointer helpers. */
function stateStoreOver(backend: StoreBackend): StateStore {
  const set = (path: string, value: unknown): void => {
    const current = backend.read();
    if (Object.is(getAtPointer(current, path), value)) return;
    backend.write(setAtPointer(current, path, value));
  };
  return {
    get: (path) => getAtPointer(backend.read(), path),
    set,
    update: (updates) => {
      let next = backend.read();
      for (const [path, value] of Object.entries(updates)) next = setAtPointer(next, path, value);
      if (next !== backend.read()) backend.write(next);
    },
    getSnapshot: backend.read,
    subscribe: backend.subscribe,
  };
}

/**
 * A settled widget's state, seeded with the spec's `state` on first write.
 * Once the widget sent its answer it reads the values it sent (from the
 * transcript), whatever this device last held.
 */
export function createWidgetStateStore(
  scope: string | null,
  hash: string,
  initialState: StateModel,
): StateStore {
  const key = widgetKey(scope, hash);
  const read = (state: GenerativeUiState): StateModel =>
    lockingSubmission(submissionOf(state, scope, hash))?.state ??
    state.widgets[key]?.state ??
    initialState;
  return stateStoreOver({
    read: () => read(useGenerativeUiStore.getState()),
    write: (next) =>
      useGenerativeUiStore.setState((current) => ({
        widgets: evictOldest({
          ...current.widgets,
          [key]: { state: next, touchedAt: Date.now() },
        }),
      })),
    subscribe: (listener) =>
      useGenerativeUiStore.subscribe((next, previous) => {
        if (read(next) !== read(previous)) listener();
      }),
  });
}

/** A throwaway in-memory store (a widget still streaming, which keeps nothing). */
export function createMemoryStateStore(initialState: StateModel): StateStore {
  let state = initialState;
  const listeners = new Set<() => void>();
  return stateStoreOver({
    read: () => state,
    write: (next) => {
      state = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
}

/** A stable 53-bit hash (cyrb53) of a widget's source, as base-36: its answers name it. */
export function widgetHash(source: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < source.length; index++) {
    const code = source.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * A settled widget's identity: its conversation and its source's hash. The
 * source survives the live block turning into its stored copy (whose id
 * differs) and a reload; two identical widgets in one conversation share
 * their state and their answer.
 */
export function widgetKey(scope: string | null, hash: string): string {
  return `${scope ?? DETACHED}:${hash}`;
}
