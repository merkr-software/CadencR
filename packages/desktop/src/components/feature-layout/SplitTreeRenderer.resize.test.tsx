// @vitest-environment jsdom
// Pinned to jsdom: react-resizable-panels needs jsdom's layout and pointer semantics.
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { panelShare } from "@/test/panel-share";
import type { LayoutLeaf, LayoutSplit } from "@/stores/feature-layout-schema";
import { useFeatureLayoutStore } from "@/stores/feature-layout-store";

import { SplitTreeRenderer } from "./SplitTreeRenderer";
import type { FeatureTabs } from "./types";

vi.mock("./TabPane", () => ({ TabPane: (): null => null }));

const FEATURE_ID = 42;
const GROUP_WIDTH = 1000;

const root: LayoutLeaf = { type: "leaf", id: "root", tabIds: ["agent"], activeTabId: "agent" };
const git: LayoutLeaf = { type: "leaf", id: "git", tabIds: ["git"], activeTabId: "git" };
const splitAt = (sizes?: [number, number]): LayoutSplit => ({
  type: "split",
  orientation: "horizontal",
  children: [root, git],
  sizes,
});

/** The split as the app renders it: from the store, which its own resizes write to. */
function StoredSplit(): ReactNode {
  const node = useFeatureLayoutStore((s) => s.features[FEATURE_ID]?.splitRoot);
  return node ? (
    <SplitTreeRenderer featureId={FEATURE_ID} node={node} path={[]} tabs={{} as FeatureTabs} />
  ) : null;
}

function store(splitRoot: LayoutSplit, focusedPaneId = "root"): void {
  useFeatureLayoutStore.getState().setState(FEATURE_ID, {
    version: 1,
    splitRoot,
    focusedPaneId,
    appliedLayoutId: null,
  });
}

function storedSizes(): [number, number] | undefined {
  const node = useFeatureLayoutStore.getState().features[FEATURE_ID]?.splitRoot;
  return node?.type === "split" ? node.sizes : undefined;
}

function panels(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>("[data-panel]"));
}

/** What each pane takes of the split on screen, in percent. */
function shownSizes(): number[] {
  return panels().map((panel) => Math.round((panelShare(panel) ?? 0) * 100));
}

function handle(): HTMLElement {
  const separator = document.querySelector<HTMLElement>("[data-separator]");
  if (!separator) throw new Error("no separator");
  // jsdom lacks the reflected ARIA properties the library's hit-test reads.
  Object.defineProperty(separator, "ariaDisabled", {
    configurable: true,
    get: () => separator.getAttribute("aria-disabled"),
  });
  return separator;
}

/** A panel's box: flex shares of the group, the separator between the two. */
function box(element: HTMLElement): DOMRect {
  const [first] = panels();
  const firstWidth = first ? (panelShare(first) ?? 0.5) * GROUP_WIDTH : 0;
  if (element.hasAttribute("data-separator")) return new DOMRect(firstWidth, 0, 1, 600);
  if (!element.hasAttribute("data-panel")) return new DOMRect(0, 0, GROUP_WIDTH, 600);
  return element === first
    ? new DOMRect(0, 0, firstWidth, 600)
    : new DOMRect(firstWidth, 0, GROUP_WIDTH - firstWidth, 600);
}

describe("SplitTreeRenderer with real panels", () => {
  beforeEach(() => {
    const boxOf = (key: "x" | "width" | "height"): ((this: HTMLElement) => number) =>
      function read(this: HTMLElement) {
        return box(this)[key];
      };
    vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(boxOf("x"));
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(boxOf("width"));
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(boxOf("height"));
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function rect(
      this: HTMLElement,
    ) {
      return box(this);
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useFeatureLayoutStore.setState({ features: {} });
  });

  it("mounts at the stored sizes and halves the split on a double-clicked handle", () => {
    store(splitAt([70, 30]));
    render(<StoredSplit />);
    expect(shownSizes()).toEqual([70, 30]);

    fireEvent.doubleClick(handle(), { clientX: 700, clientY: 100 });

    expect(shownSizes()).toEqual([50, 50]);
    expect(storedSizes()).toEqual([50, 50]);
  });

  it("shows sizes stored under a mounted split, as a saved layout is applied", () => {
    store(splitAt([70, 30]));
    render(<StoredSplit />);

    act(() => store(splitAt([40, 60])));
    expect(shownSizes()).toEqual([40, 60]);

    // Without sizes, the panes share the split equally.
    act(() => store(splitAt()));
    expect(shownSizes()).toEqual([50, 50]);
  });

  it("still shows stored sizes after the user resized the split", () => {
    store(splitAt([70, 30]));
    render(<StoredSplit />);
    fireEvent.keyDown(handle(), { key: "ArrowLeft" });
    expect(shownSizes()).toEqual([65, 35]);
    expect(storedSizes()).toEqual([65, 35]);

    act(() => store(splitAt([40, 60])));

    expect(shownSizes()).toEqual([40, 60]);
    expect(storedSizes()).toEqual([40, 60]);
  });

  it("leaves an open pop pane at the share it opens at, not a stored sliver", () => {
    store({ ...splitAt([96, 4]), children: [root, { ...git, pop: true }] }, "git");
    render(<StoredSplit />);

    expect(shownSizes()).toEqual([90, 10]);
  });
});
