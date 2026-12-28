import { create } from "zustand";
import type { GuideId, GuideOrigin } from "@/lib/guides/guide-types";

export interface PlayingGuide {
  id: GuideId;
  step: number;
  origin: GuideOrigin;
  /** The guides played one after the other, this one included; empty for a guide alone. */
  tour: readonly GuideId[];
  /** Tells a guide played again from the one it replaces. */
  run: number;
}

interface GuideState {
  /** The guide on screen: one at a time. */
  playing: PlayingGuide | null;
  /** The guides whose concept is on screen now; one per surface that shows it. */
  moments: readonly GuideId[];
  /** Closed or finished since the app started: never again by themselves. */
  over: ReadonlySet<GuideId>;
  play: (id: GuideId, origin: GuideOrigin, tour?: readonly GuideId[]) => void;
  goTo: (step: number) => void;
  close: () => void;
  markOver: (id: GuideId) => void;
  /** The concept of `id` is on screen; the returned function says it left. */
  enterMoment: (id: GuideId) => () => void;
}

/**
 * Which guide plays, and which could. Only what is on screen: what was seen and
 * whether guides are on belong to the settings (`lib/guides/guide-settings.ts`).
 */
export const useGuideStore = create<GuideState>((set) => ({
  playing: null,
  moments: [],
  over: new Set(),
  play: (id, origin, tour = []) =>
    set(({ playing }) => ({
      playing: { id, origin, tour, step: 0, run: (playing?.run ?? 0) + 1 },
    })),
  goTo: (step) => set(({ playing }) => ({ playing: playing && { ...playing, step } })),
  close: () => set({ playing: null }),
  markOver: (id) => set(({ over }) => ({ over: new Set(over).add(id) })),
  enterMoment: (id) => {
    set(({ moments }) => ({ moments: [...moments, id] }));
    return () =>
      set(({ moments }) => {
        // Two surfaces can show the same concept: only one of them left.
        const index = moments.lastIndexOf(id);
        return index < 0 ? {} : { moments: moments.toSpliced(index, 1) };
      });
  },
}));
