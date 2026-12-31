import { create, type StoreApi, type UseBoundStore } from "zustand";

/** The view asked may still have to open and load; past this, the user moved on. */
const REQUEST_TTL_MS = 15_000;

type ViewRequest<Asked> = Asked & { featureId: number; at: number };

/**
 * "Show this", asked of a view of the same conversation that may not be open
 * yet. The view takes the request once it can answer it.
 */
interface ViewRequestStore<Asked> {
  useStore: UseBoundStore<StoreApi<{ request: ViewRequest<Asked> | null }>>;
  ask: (featureId: number, asked: Asked) => void;
  /** Clears `request` once answered (only that one: a newer request stays). */
  take: (request: ViewRequest<Asked>) => void;
}

function createViewRequestStore<Asked>(): ViewRequestStore<Asked> {
  const useStore = create<{ request: ViewRequest<Asked> | null }>(() => ({ request: null }));
  return {
    useStore,
    ask: (featureId, asked) =>
      useStore.setState({ request: { ...asked, featureId, at: Date.now() } }),
    take: (request) =>
      useStore.setState((state) => (state.request === request ? { request: null } : state)),
  };
}

/** Whether a request still says what the user wants; one left waiting would move the view under them. */
export function isFreshRequest({ at }: { at: number }, now = Date.now()): boolean {
  return now - at <= REQUEST_TTL_MS;
}

/** The diff a file is asked in: the working copy's, or the branch's against its target. */
export type DiffFileView = "uncommitted" | "vs-target";

/**
 * "Show this file's changes", asked from outside the Git tab (the Home tab).
 * The diff takes it once it lists the file (`useDiffFileRequest`).
 */
const requests = createViewRequestStore<{ view: DiffFileView; file: string }>();

export const useDiffFileRequestStore = requests.useStore;
export const takeDiffFile = requests.take;

export function requestDiffFile(featureId: number, view: DiffFileView, file: string): void {
  requests.ask(featureId, { view, file });
}

/** What a conversation's transcript is asked to show. */
export type TranscriptTarget =
  | { kind: "message"; messageId: number }
  /** A sub-agent's card, by the call that launched it. */
  | { kind: "subagent"; toolUseId: string };

export type TranscriptRevealRequest = ViewRequest<{ target: TranscriptTarget }>;

/**
 * "Show this in the conversation", asked from outside its transcript (the Home
 * tab). The transcript takes it once it is on screen (`useTranscriptReveal`).
 */
const reveals = createViewRequestStore<{ target: TranscriptTarget }>();

export const useTranscriptRevealStore = reveals.useStore;
export const takeTranscriptReveal = reveals.take;

export function requestTranscriptReveal(featureId: number, target: TranscriptTarget): void {
  reveals.ask(featureId, { target });
}
