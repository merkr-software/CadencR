import { create } from "zustand";

/** Kept by this device: whoever swiped a row on a phone knows the gesture on that phone. */
const LEARNED_KEY = "cadencr.phone.rowSwipeLearned";

interface RowSwipeHintState {
  /** The user swiped a row open, or closed the hint: there is nothing left to teach. */
  learned: boolean;
  /** Whether a row already peeked since the app started: once is a hint, more is noise. */
  peeked: boolean;
  /** How many rows that swipe the list holds. */
  rows: number;
  learn: () => void;
  notePeek: () => void;
  /** Counts a mounted row in; returns what counts it out. */
  addRow: () => () => void;
}

/** What the phone's list still has to teach about swiping its rows (`RowSwipeHint`). */
export const useRowSwipeHintStore = create<RowSwipeHintState>((set, get) => ({
  learned: readLearned(),
  peeked: false,
  rows: 0,
  learn: () => {
    if (get().learned) return;
    set({ learned: true });
    writeLearned();
  },
  notePeek: () => set({ peeked: true }),
  addRow: () => {
    set(({ rows }) => ({ rows: rows + 1 }));
    return () => set(({ rows }) => ({ rows: rows - 1 }));
  },
}));

// Best effort: without storage the hint shows once more, not worth a toast.
function readLearned(): boolean {
  try {
    return localStorage.getItem(LEARNED_KEY) !== null;
  } catch (error) {
    console.warn("[row-swipe-hint] failed to read:", error);
    return false;
  }
}

function writeLearned(): void {
  try {
    localStorage.setItem(LEARNED_KEY, "1");
  } catch (error) {
    console.warn("[row-swipe-hint] failed to write:", error);
  }
}
