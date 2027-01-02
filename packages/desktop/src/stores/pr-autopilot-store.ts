import { replaceEqualDeep } from "@tanstack/react-query";
import { create } from "zustand";
import { listPrAutopilots, type PrAutopilot } from "@/api/generated";
import { apiErrorMessage } from "@/lib/api-errors";

/**
 * The pull requests agents look after, as the service lists them. Read when the
 * app socket opens and each time the service says one changed
 * (`app.pr_autopilot_changed`); nothing here guesses.
 */
interface PrAutopilotStore {
  /** A conversation absent from here has its follow-up off, once `loaded`. */
  byFeature: Readonly<Record<number, PrAutopilot>>;
  loaded: boolean;
  /** Why the last read failed. */
  error: string | null;
  refreshing: boolean;
}

export const usePrAutopilotStore = create<PrAutopilotStore>(() => ({
  byFeature: {},
  loaded: false,
  error: null,
  refreshing: false,
}));

/** Reads answer in any order: one started before the last applied is dropped. */
let started = 0;
let applied = 0;

export async function refreshPrAutopilots(): Promise<void> {
  const read = ++started;
  usePrAutopilotStore.setState({ refreshing: true });
  let next: Partial<PrAutopilotStore>;
  try {
    const list = await listPrAutopilots();
    const byFeature = Object.fromEntries(list.map((entry) => [entry.feature_id, entry]));
    // What did not change keeps its identity: whole lists are derived from it.
    const known = usePrAutopilotStore.getState().byFeature;
    next = { byFeature: replaceEqualDeep(known, byFeature), loaded: true, error: null };
  } catch (error) {
    next = { error: apiErrorMessage(error, String(error)) };
  }
  if (read < applied) return;
  applied = read;
  usePrAutopilotStore.setState({ ...next, refreshing: read !== started });
}

/** The follow-up of a conversation, whichever of its pull requests it is about. */
export function selectPrAutopilot(
  featureId: number,
): (state: PrAutopilotStore) => PrAutopilot | undefined {
  return (state) => state.byFeature[featureId];
}

/** The same, only when it is about pull request `prNumber`. */
export function selectPrAutopilotOf(
  featureId: number,
  prNumber: number,
): (state: PrAutopilotStore) => PrAutopilot | undefined {
  return ({ byFeature }) => {
    const autopilot = byFeature[featureId];
    return autopilot?.pr_number === prNumber ? autopilot : undefined;
  };
}
