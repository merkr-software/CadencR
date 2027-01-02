/** The panes of an interface that opens (`interface-opening.ts`): which ones come in, and from where. */

const PANEL = "resizable-panel";
const GROUP = '[data-slot="resizable-panel-group"]';

/** A pane, or a split of several, that takes its place beside the agent's. */
export interface EnteringPane {
  /** The flex item whose weight opens it. */
  panel: HTMLElement;
  /** The agent's side of the split, which gives it its room, and its weight before. */
  beside: HTMLElement;
  besideWeight: number;
  /** The box that clips what is not uncovered yet. */
  clip: HTMLElement;
  clipStyle: Keyframe;
  /** What the panel shows, held at its final size along its split. */
  content: HTMLElement;
  heldStyle: Keyframe;
  /**
   * What each of its panes shows: the card comes in first, its content after.
   * Held both ways: a split further out moves too, and a terminal refitted at
   * every frame would resize its shell each time.
   */
  contents: HeldContent[];
}

interface HeldContent {
  element: HTMLElement;
  heldStyle: Keyframe;
}

/**
 * Walks from the agent's pane up to the shell: at each split, the other side is
 * what opens. Outermost first. A side with a native view is left in its place.
 */
export function enteringPanes(
  shell: HTMLElement,
  agentPane: HTMLElement,
  nativePaneIds: readonly string[],
): EnteringPane[] {
  const entering: EnteringPane[] = [];
  let inside = agentPane;
  for (;;) {
    const group = inside.parentElement?.closest<HTMLElement>(GROUP);
    if (!group || !shell.contains(group)) return entering.toReversed();
    const panels = [...group.children].filter(
      (child): child is HTMLElement => child instanceof HTMLElement && child.dataset.slot === PANEL,
    );
    const ownIndex = panels.findIndex((panel) => panel.contains(agentPane));
    const panel = panels[ownIndex === 0 ? 1 : 0];
    const beside = panels[ownIndex];
    const pane =
      panel && beside && enteringPane({ group, panel, beside }, ownIndex === 0 ? "start" : "end");
    if (pane && !holdsAny(pane.panel, nativePaneIds)) entering.push(pane);
    inside = group;
  }
}

/** `facing`: the side of the panel turned to the agent's, which its content is pinned to. */
function enteringPane(
  { group, panel, beside }: Record<"group" | "panel" | "beside", HTMLElement>,
  facing: "start" | "end",
): EnteringPane | null {
  const clip = panel.firstElementChild;
  const content = clip?.firstElementChild;
  if (!(clip instanceof HTMLElement) || !(content instanceof HTMLElement)) return null;
  const { width, height } = content.getBoundingClientRect();
  if (width === 0 || height === 0) return null;
  const horizontal = getComputedStyle(group).flexDirection === "row";
  const pinned = facing === "start" ? "0px" : "auto";
  const opposite = facing === "start" ? "auto" : "0px";
  return {
    panel,
    beside,
    besideWeight: weightOf(panel) + weightOf(beside),
    clip,
    clipStyle: { overflow: "hidden", position: "relative" },
    content,
    heldStyle: horizontal
      ? { position: "absolute", top: "0px", left: pinned, right: opposite, width: `${width}px` }
      : { position: "absolute", left: "0px", top: pinned, bottom: opposite, height: `${height}px` },
    contents: [...content.querySelectorAll<HTMLElement>("[data-pane-body] > :first-child")].map(
      heldContent,
    ),
  };
}

function heldContent(element: HTMLElement): HeldContent {
  const { width, height } = element.getBoundingClientRect();
  const [minWidth, minHeight] = [`${width}px`, `${height}px`];
  return { element, heldStyle: { width: minWidth, minWidth, height: minHeight, minHeight } };
}

function weightOf(panel: HTMLElement): number {
  return Number.parseFloat(getComputedStyle(panel).flexGrow) || 0;
}

function holdsAny(panel: HTMLElement, paneIds: readonly string[]): boolean {
  return paneIds.some((id) => panel.querySelector(`[data-pane-id="${CSS.escape(id)}"]`) !== null);
}

/**
 * The boxes around the agent, from the shell in: alone it has margins, in a
 * split it gives them up, and its strip drops to line up with its neighbour's.
 */
const SPACED_BOXES = {
  frame: (pane: HTMLElement) => pane.closest<HTMLElement>("[data-pane-frame]"),
  strip: (pane: HTMLElement) => pane.querySelector<HTMLElement>(":scope > [data-pane-tab-strip]"),
  body: (pane: HTMLElement) => pane.querySelector<HTMLElement>(":scope > [data-pane-body]"),
} as const;

type Padding = Record<"paddingTop" | "paddingRight" | "paddingBottom" | "paddingLeft", string>;
export type Paddings = ReadonlyMap<string, Padding>;

function paddingOf(element: HTMLElement): Padding {
  const { paddingTop, paddingRight, paddingBottom, paddingLeft } = getComputedStyle(element);
  return { paddingTop, paddingRight, paddingBottom, paddingLeft };
}

function spacedBoxes(shell: HTMLElement, pane: HTMLElement): Array<[string, HTMLElement]> {
  const boxes: Array<[string, HTMLElement]> = [["shell", shell]];
  for (const [name, find] of Object.entries(SPACED_BOXES)) {
    const element = find(pane);
    if (element) boxes.push([name, element]);
  }
  const composer = shell.querySelector<HTMLElement>("[data-agent-prompt-bar]");
  if (composer) boxes.push(["composer", composer]);
  return boxes;
}

export function closedPaddings(shell: HTMLElement, pane: HTMLElement): Paddings {
  return new Map(spacedBoxes(shell, pane).map(([name, element]) => [name, paddingOf(element)]));
}

/** The boxes whose padding the opening changes, and the one each starts from. */
export function openingPaddings(
  shell: HTMLElement,
  pane: HTMLElement,
  closed: Paddings,
): Array<{ element: HTMLElement; from: Padding }> {
  return spacedBoxes(shell, pane).flatMap(([name, element]) => {
    const from = closed.get(name);
    if (!from || JSON.stringify(from) === JSON.stringify(paddingOf(element))) return [];
    return [{ element, from }];
  });
}
