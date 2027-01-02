import { EASE_FLUID } from "@/lib/animations/easing";

import {
  closedPaddings,
  enteringPanes,
  openingPaddings,
  type EnteringPane,
  type Paddings,
} from "./interface-opening-panes";
import { tabFlight, tabTriggers, type ClosedTab } from "./interface-opening-tabs";

/**
 * The moment a conversation's first message is sent: its interface, closed until
 * then, comes to life in one gesture.
 *
 *  1. The tabs wake one after the other, from the agent's, while a light runs
 *     along the line they stand on.
 *  2. The panes open: each pushes the agent's aside from its own edge, and the
 *     tabs that live there fly over from the strip and land as it settles.
 *  3. What the panes show fades in, with the strip's controls.
 *
 * Everything here is drawn over the final layout, already committed: nothing is
 * stored, no panel is resized, and ending early (`stop`) leaves what is under.
 */

/** A tab's wake, and the delay between two neighbours. */
const WAKE_MS = 300;
const WAKE_STEP_MS = 40;
/** The panes start once the first tabs are awake. */
const OPEN_DELAY_MS = 200;
const OPEN_MS = 620;
/** The ranks close sooner than the panes settle: the strip's controls come next to them. */
const RANKS_MS = OPEN_MS * 0.6;
/** Between a split and the one inside it, and between two tabs that fly. */
const OPEN_STEP_MS = 90;
const REVEAL_MS = 320;
/** Leaves gently, lands softly: the pane's edge and its tabs travel together. */
const OPEN_EASING = "cubic-bezier(0.6, 0, 0.1, 1)";
/** A disabled tab's opacity (`DISABLED_TAB_CLASS` in PaneTabTriggers.tsx). */
const ASLEEP_OPACITY = 0.5;

const STRIP = ":scope > [data-pane-tab-strip]";
/** Each control at the end of a strip. */
const STRIP_TOOLS = "[data-pane-strip-tools] > *";

/** The interface as it was while closed, read just before it opens. */
export interface ClosedInterface {
  tabs: ReadonlyMap<string, ClosedTab>;
  paddings: Paddings;
  /** The strip's controls already there (an agents page pane has some). */
  tools: ReadonlySet<Element>;
}

export interface OpeningLayout {
  /** The pane the agent is in, which held the whole page. */
  agentPaneId: string;
  /** Panes whose view is native: placed by its bounds, it can be neither clipped nor faded. */
  nativePaneIds: readonly string[];
}

/** Null when nothing is on screen to start from. */
export function readClosedInterface(shell: HTMLElement): ClosedInterface | null {
  if (shell.getClientRects().length === 0) return null;
  const pane = shell.querySelector<HTMLElement>("[data-pane-id]");
  if (!pane) return null;
  const tabs = new Map<string, ClosedTab>();
  tabTriggers(shell).forEach((trigger, index) => {
    tabs.set(trigger.dataset.featureTabKind ?? "", {
      index,
      rect: trigger.getBoundingClientRect(),
      // The one open tab is the agent's. Not `aria-disabled`: the tabs may be
      // enabled a commit before the interface opens.
      asleep: trigger.getAttribute("aria-selected") !== "true",
    });
  });
  return {
    tabs,
    paddings: closedPaddings(shell, pane),
    tools: new Set(shell.querySelectorAll(STRIP_TOOLS)),
  };
}

/** Plays the opening over the layout just committed. Returns what ends it at once. */
export function openInterface(
  shell: HTMLElement,
  closed: ClosedInterface,
  { agentPaneId, nativePaneIds }: OpeningLayout,
): () => void {
  const agentPane = shell.querySelector<HTMLElement>(`[data-pane-id="${CSS.escape(agentPaneId)}"]`);
  if (!agentPane) return () => {};
  const stage = new Stage(shell);
  const entering = enteringPanes(shell, agentPane, nativePaneIds);
  // Where each tab ends, read before anything moves.
  const landings = new Map(tabTriggers(shell).map((tab) => [tab, tab.getBoundingClientRect()]));

  entering.forEach((pane, depth) => openPane(stage, pane, depth));
  for (const { element, from } of openingPaddings(shell, agentPane, closed.paddings)) {
    stage.animate(element, [{ ...from, offset: 0 }], OPENING);
  }
  // Now laid out as on the first frame: where the tabs that stay start from.
  moveTabs(stage, closed, landings, agentPane);
  runLight(stage, agentPane.querySelector<HTMLElement>(STRIP));
  for (const tools of agentPane.querySelectorAll<HTMLElement>(`${STRIP} ${STRIP_TOOLS}`)) {
    if (closed.tools.has(tools)) continue;
    stage.animate(tools, [{ opacity: 0, offset: 0 }], {
      duration: REVEAL_MS,
      delay: OPEN_DELAY_MS + RANKS_MS,
      easing: EASE_FLUID,
    });
  }
  stage.play();
  return () => stage.stop();
}

const OPENING: KeyframeAnimationOptions = {
  duration: OPEN_MS,
  delay: OPEN_DELAY_MS,
  easing: OPEN_EASING,
};

/** The pane grows out of its edge at its final size, uncovered by its moving panel. */
function openPane(stage: Stage, pane: EnteringPane, depth: number): void {
  const delay = OPEN_DELAY_MS + depth * OPEN_STEP_MS;
  const timing = { duration: OPEN_MS, delay, easing: OPEN_EASING };
  const held = { duration: OPEN_MS + delay };
  // Together they always weigh the same, so they fill the split at every frame.
  stage.animate(pane.panel, [{ flexGrow: 0, offset: 0 }], timing);
  stage.animate(pane.beside, [{ flexGrow: pane.besideWeight, offset: 0 }], timing);
  stage.animate(pane.clip, [pane.clipStyle, pane.clipStyle], held);
  stage.animate(pane.content, [pane.heldStyle, pane.heldStyle], held);
  pane.contents.forEach(({ element, heldStyle }, index) => {
    stage.animate(element, [heldStyle, heldStyle], held);
    stage.animate(element, [{ opacity: 0, offset: 0 }], {
      duration: REVEAL_MS,
      delay: delay + OPEN_MS * 0.55 + index * OPEN_STEP_MS,
      easing: EASE_FLUID,
    });
  });
}

/** A flying tab is a card of its own over what it crosses, and a tab again once it lands. */
const SURFACE = "var(--background)";
const IN_FLIGHT = { backgroundColor: SURFACE, boxShadow: "var(--opening-tab-shadow)" };
const LIFT: Keyframe[] = [
  { backgroundColor: "transparent", boxShadow: "var(--opening-tab-flat)" },
  { ...IN_FLIGHT, offset: 0.15 },
  { ...IN_FLIGHT, offset: 0.8 },
  { backgroundColor: SURFACE, boxShadow: "var(--opening-tab-flat)" },
];

/** Wakes the tabs, closes the ranks of those that stay, and flies the others to their pane. */
function moveTabs(
  stage: Stage,
  closed: ClosedInterface,
  landings: ReadonlyMap<HTMLElement, DOMRect>,
  agentPane: HTMLElement,
): void {
  let flights = 0;
  for (const [tab, landing] of landings) {
    const before = closed.tabs.get(tab.dataset.featureTabKind ?? "");
    if (!before) {
      stage.animate(tab, [{ opacity: 0, offset: 0 }], { duration: WAKE_MS, delay: OPEN_DELAY_MS });
      continue;
    }
    const wake = { duration: WAKE_MS, delay: before.index * WAKE_STEP_MS, easing: EASE_FLUID };
    if (agentPane.contains(tab)) {
      if (before.asleep) stage.animate(tab, [{ opacity: ASLEEP_OPACITY, offset: 0 }], wake);
      const shift = before.rect.left - tab.getBoundingClientRect().left;
      if (Math.abs(shift) < 1) continue;
      stage.animate(tabBox(tab), [{ transform: `translateX(${shift}px)`, offset: 0 }], {
        ...OPENING,
        duration: RANKS_MS,
      });
      continue;
    }
    const delay = OPEN_DELAY_MS + flights++ * (OPEN_STEP_MS / 2);
    const flight = tabFlight(tab, before.rect, landing);
    stage.add(flight.ghost, flight.start);
    stage.animate(flight.ghost, [{ opacity: ASLEEP_OPACITY, offset: 0 }], wake);
    stage.animate(flight.ghost, flight.path, { duration: OPEN_MS, delay, easing: OPEN_EASING });
    stage.animate(flight.ghost, LIFT, { duration: OPEN_MS, delay });
    if (flight.lostLabel) {
      stage.animate(flight.lostLabel, [{ opacity: 1 }, { opacity: 0 }], {
        duration: OPEN_MS,
        delay,
        easing: OPEN_EASING,
      });
    }
    // The tab itself shows once its double has landed on it.
    stage.animate(tabBox(tab), [{ opacity: 0 }, { opacity: 0 }], { duration: OPEN_MS + delay });
  }
  // A list clips its tabs, and these start past its end: the strip clips them instead.
  const list = agentPane.querySelector<HTMLElement>(`${STRIP} [role="tablist"]`);
  if (list) {
    const unclipped = { overflow: "visible", minWidth: "0px" };
    stage.animate(list, [unclipped, unclipped], { duration: OPEN_DELAY_MS + RANKS_MS });
  }
}

/** The tab with its close control. */
function tabBox(tab: HTMLElement): HTMLElement {
  return tab.closest<HTMLElement>("[data-pane-tab]") ?? tab;
}

/** One light along the line under the strip, as the tabs above it wake. */
function runLight(stage: Stage, strip: HTMLElement | null): void {
  if (!strip) return;
  const rect = strip.getBoundingClientRect();
  const track = document.createElement("div");
  track.dataset.openingLight = "";
  const light = document.createElement("span");
  track.append(light);
  stage.add(track, { left: rect.left, top: rect.bottom - 1.5, width: rect.width });
  stage.animate(
    light,
    [{ transform: "translateX(-100%)" }, { transform: `translateX(${rect.width}px)` }],
    { duration: OPEN_DELAY_MS + OPEN_MS * 0.8, easing: "cubic-bezier(0.45, 0, 0.4, 1)" },
  );
}

/** What is drawn on top of the shell, and every animation of one opening. */
class Stage {
  private readonly animations: Animation[] = [];
  private readonly overlay = document.createElement("div");
  private readonly origin: DOMRect;
  private frame = 0;
  private stopped = false;

  constructor(private readonly shell: HTMLElement) {
    this.origin = shell.getBoundingClientRect();
    this.overlay.dataset.interfaceOpening = "";
    this.overlay.setAttribute("aria-hidden", "true");
    shell.append(this.overlay);
    // A press means the user is at work: everything is in place at once.
    shell.addEventListener("pointerdown", this.stop, { capture: true });
  }

  /** Draws `element` over the shell, at a place given in the window's coordinates. */
  add(element: HTMLElement, at: { left: number; top: number; width: number }): void {
    element.style.left = `${at.left - this.origin.left}px`;
    element.style.top = `${at.top - this.origin.top}px`;
    element.style.width = `${at.width}px`;
    this.overlay.append(element);
  }

  /** Holds `element` on its first frame until `play`. Keyframes without an end go to its own style. */
  animate(element: HTMLElement, keyframes: Keyframe[], options: KeyframeAnimationOptions): void {
    const animation = element.animate(keyframes, { ...options, fill: "backwards" });
    animation.pause();
    this.animations.push(animation);
  }

  /**
   * Starts two frames later. The commit that opened the interface is long, and
   * an animation is timed from its frame's vsync: the first frame after such a
   * commit still carries the one from before it, and would skip the beginning.
   */
  play(): void {
    this.frame = requestAnimationFrame(() => {
      this.frame = requestAnimationFrame(() => {
        for (const animation of this.animations) animation.play();
        void Promise.allSettled(this.animations.map((animation) => animation.finished)).then(
          this.stop,
        );
      });
    });
  }

  readonly stop = (): void => {
    if (this.stopped) return;
    this.stopped = true;
    cancelAnimationFrame(this.frame);
    this.shell.removeEventListener("pointerdown", this.stop, { capture: true });
    for (const animation of this.animations) animation.cancel();
    this.overlay.remove();
  };
}
