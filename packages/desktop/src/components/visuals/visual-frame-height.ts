import {
  useLayoutEffect,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  rememberedExpanded,
  rememberedHeight,
  rememberExpanded,
  rememberHeight,
} from "@/lib/visuals/height-cache";

/**
 * Height held for a visual never drawn at this width, until it reports its own.
 * About a screen of transcript: a conversation opens on its end, so what sits
 * above the visual is then out of view already, and does not have to leave it
 * as the visual turns out taller than a loader.
 */
export const INITIAL_HEIGHT = 480;
/**
 * Taller visuals are clipped to this height instead of flooding the
 * transcript: the frame fades out over its bottom edge, stops scrolling (the
 * faded part would be unreadable) and offers to show the whole visual.
 */
const MAX_HEIGHT = 1600;
/**
 * The whole visual still stops here: one sized from `100vh` grows with every
 * frame resize, and must not grow forever. Past it the frame scrolls.
 */
const MAX_EXPANDED_HEIGHT = 10 * MAX_HEIGHT;
/**
 * A visual at most this much over MAX_HEIGHT shows whole: clipping it would
 * hide fewer pixels than the fade covers, behind a button.
 */
const CLIP_TOLERANCE_PX = 120;
/** The inline height of a visual whose content is `height` tall, before "Show the whole visual". */
function collapsedHeight(height: number): number {
  return height > MAX_HEIGHT + CLIP_TOLERANCE_PX ? MAX_HEIGHT : height;
}
/** The inline height of a visual whose content is `height` tall, once the user asked for all of it. */
function expandedHeight(height: number): number {
  return Math.min(height, MAX_EXPANDED_HEIGHT);
}

interface FrameState {
  /** The content's own height. */
  height: number;
  fullscreen: boolean;
  /** The user asked for the whole of it. */
  uncapped: boolean;
  painted: boolean;
  failed: boolean;
}

interface FrameLayout {
  frameHeight: number;
  /** Cut at MAX_HEIGHT until the user asks for the rest. */
  clipped: boolean;
  /** A remount starts at the clipped height: the button under it takes its room already. */
  wasClipped: boolean;
}

/** How much of a visual its frame shows. */
export function frameLayout(state: FrameState): FrameLayout {
  const { height, uncapped, painted, failed } = state;
  const capped = !state.fullscreen && !uncapped;
  return {
    frameHeight: failed ? 0 : uncapped ? expandedHeight(height) : collapsedHeight(height),
    clipped: capped && painted && collapsedHeight(height) < height,
    wasClipped: capped && !painted && !failed && height === MAX_HEIGHT,
  };
}

/** A remount starts as this one shows: clipped, or expanded up to its ceiling. */
export function rememberShownHeight(
  html: string,
  alias: string | undefined,
  height: number,
  width: number,
): void {
  const shown = rememberedExpanded(html) ? expandedHeight(height) : collapsedHeight(height);
  rememberHeight(html, shown, width);
  if (alias) rememberHeight(alias, shown, width);
}

/** The user asked for the whole of a visual clipped at the inline cap: a remount shows it so. */
export function rememberExpansion(
  html: string,
  alias: string | undefined,
  height: number,
  width: number,
): void {
  rememberExpanded(html, expandedHeight(height), width);
  if (alias) rememberExpanded(alias, expandedHeight(height), width);
}

/** The frame's height: what the visual reports, and until then what it had last time. */
export function useFrameHeight(
  html: string,
  fullscreen: boolean,
  frameRef: RefObject<HTMLIFrameElement | null>,
): [number, Dispatch<SetStateAction<number>>] {
  const [height, setHeight] = useState(() =>
    fullscreen ? INITIAL_HEIGHT : (rememberedHeight(html) ?? INITIAL_HEIGHT),
  );
  // That one guessed at the width of the last visual drawn: now the frame's own
  // is known, before anything is painted.
  useLayoutEffect(() => {
    const known = fullscreen ? undefined : rememberedHeight(html, frameRef.current?.clientWidth);
    if (known !== undefined) setHeight(known);
  }, [frameRef, fullscreen, html]);
  return [height, setHeight];
}
