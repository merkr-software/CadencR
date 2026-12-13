// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDiagram } from "./diagram";

type TestWindow = Window &
  typeof globalThis & {
    cadencr?: {
      diagram?: (container: unknown, spec: unknown) => SVGSVGElement;
      openFile?: (path: string, line?: number) => void;
      icon?: (name: string) => SVGSVGElement | null;
    };
    dagre?: unknown;
  };

const SPEC = {
  groups: [{ id: "svc", label: "Rust service" }],
  nodes: [
    { id: "ui", label: "Composer", icon: "message-square" },
    { id: "api", label: "Router", group: "svc", highlight: true, tone: "primary" },
    { id: "db", label: "SQLite", group: "svc", file: "src/db.rs", line: 4 },
    { id: "cli", label: "claude CLI", detail: "stream-json over stdio" },
  ],
  edges: [
    { from: "ui", to: "api", label: "prompt" },
    { from: "api", to: "db", dashed: true },
    { from: "api", to: "cli", tone: "warning" },
    { from: "db", to: "ui", label: "events" },
  ],
};

function setup(width = 720) {
  const win = window as TestWindow;
  const openFile = vi.fn();
  win.cadencr = { openFile };
  installDiagram(win);
  const container = document.createElement("div");
  Object.defineProperty(container, "clientWidth", { configurable: true, value: width });
  document.body.replaceChildren(container);
  const diagram = win.cadencr.diagram;
  if (!diagram) throw new Error("cadencr.diagram was not installed");
  return { win, container, openFile, diagram };
}

/** A ResizeObserver the test drives: `resize()` runs every live callback. */
class FakeResizeObserver {
  static live = new Set<FakeResizeObserver>();
  constructor(private readonly callback: () => void) {}
  observe() {
    FakeResizeObserver.live.add(this);
  }
  disconnect() {
    FakeResizeObserver.live.delete(this);
  }
  static async resize() {
    for (const observer of FakeResizeObserver.live) observer.callback();
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}

const hover = (svg: SVGSVGElement, id: string, part = ".cd-card") =>
  svg
    .querySelector(`.cd-node[data-id="${id}"] ${part}`)
    ?.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));

const nearIds = (svg: SVGSVGElement) =>
  [...svg.querySelectorAll<SVGGElement>(".cd-node.is-near")].map((n) => n.dataset.id).sort();

describe("cadencr.diagram", () => {
  beforeEach(() => document.head.replaceChildren());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    FakeResizeObserver.live.clear();
    document.documentElement.removeAttribute("data-animations");
  });

  it("publishes dagre and the helper on the visual's window", () => {
    const { win } = setup();
    expect(typeof win.cadencr?.diagram).toBe("function");
    expect(win.dagre).toHaveProperty("layout");
  });

  it("draws cards, curved edges with arrowheads, label chips and groups", () => {
    const { container, diagram } = setup();
    const svg = diagram(container, SPEC);
    expect(svg.parentElement?.className).toBe("cd-scroll");
    expect(container.firstElementChild).toBe(svg.parentElement);
    expect(svg.querySelectorAll(".cd-node")).toHaveLength(4);
    expect(svg.querySelectorAll(".cd-edge-path")).toHaveLength(4);
    expect(svg.querySelectorAll(".cd-edge-arrow")).toHaveLength(4);
    expect([...svg.querySelectorAll(".cd-edge-text")].map((text) => text.textContent)).toEqual([
      "prompt",
      "events",
    ]);
    expect(svg.querySelector(".cd-group-label")?.textContent).toBe("RUST SERVICE");
    for (const path of svg.querySelectorAll(".cd-edge-path")) {
      expect(path.getAttribute("d")).toMatch(/^M[\d.,-]+ (C|L)/);
    }
    expect(svg.querySelector(".cd-edge.is-dashed")?.getAttribute("data-to")).toBe("db");
    expect(svg.querySelector('.cd-node[data-id="api"]')?.classList).toContain("is-highlight");
    expect(svg.querySelector('.cd-node[data-id="api"] .cd-ring')).not.toBeNull();
    expect(svg.querySelector('.cd-node[data-id="api"]')?.getAttribute("style")).toContain(
      "--cd-tone: var(--primary)",
    );
    expect(document.getElementById("cadencr-diagram-style")).not.toBeNull();
  });

  it("falls back to top-to-bottom when left-to-right is wider than the container", () => {
    const { container, diagram } = setup(260);
    const svg = diagram(container, {
      nodes: ["a", "b", "c", "d", "e"].map((id) => ({ id, label: `Step ${id}` })),
      edges: [
        { from: "a", to: "b" },
        { from: "b", to: "c" },
        { from: "c", to: "d" },
        { from: "d", to: "e" },
      ],
    });
    const [, , width, height] = (svg.getAttribute("viewBox") ?? "").split(" ").map(Number);
    expect(height).toBeGreaterThan(width ?? 0);
    expect(Number(svg.getAttribute("width"))).toBeLessThanOrEqual(260);
  });

  it("opens file nodes through cadencr.openFile, by click or keyboard", () => {
    const { container, diagram, openFile } = setup();
    const svg = diagram(container, SPEC);
    const db = svg.querySelector<SVGGElement>('.cd-node[data-id="db"]');
    expect(db?.getAttribute("role")).toBe("link");
    expect(db?.getAttribute("tabindex")).toBe("0");
    db?.querySelector(".cd-card")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(openFile).toHaveBeenCalledWith("src/db.rs", 4);
    db?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(openFile).toHaveBeenCalledTimes(2);
    svg
      .querySelector('.cd-node[data-id="ui"]')
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(openFile).toHaveBeenCalledTimes(2);
  });

  it("brings out a hovered card's edges and neighbours", () => {
    const { container, diagram } = setup();
    const svg = diagram(container, SPEC);
    const cli = svg.querySelector('.cd-node[data-id="cli"] .cd-card');
    cli?.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    expect(svg.classList).toContain("is-focused");
    const near = [...svg.querySelectorAll<SVGGElement>(".cd-node.is-near")].map(
      (n) => n.dataset.id,
    );
    expect(near.sort()).toEqual(["api", "cli"]);
    expect(svg.querySelectorAll(".cd-edge.is-near")).toHaveLength(1);
    svg.dispatchEvent(new MouseEvent("pointerleave"));
    expect(svg.classList).not.toContain("is-focused");
  });

  it("ends the hover when the pointer leaves the document or the window loses focus", () => {
    const { container, diagram } = setup();
    const svg = diagram(container, SPEC);
    const hover = () =>
      svg
        .querySelector('.cd-node[data-id="cli"] .cd-card')
        ?.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    hover();
    document.documentElement.dispatchEvent(new MouseEvent("mouseleave"));
    expect(svg.classList).not.toContain("is-focused");
    hover();
    window.dispatchEvent(new Event("blur"));
    expect(svg.classList).not.toContain("is-focused");
  });

  it("keeps a keyboard-focused card emphasized when the pointer leaves", () => {
    const { container, diagram } = setup();
    const svg = diagram(container, SPEC);
    const db = svg.querySelector<SVGGElement>('.cd-node[data-id="db"]');
    db?.focus();
    expect(svg.classList).toContain("is-focused");
    svg
      .querySelector('.cd-node[data-id="cli"] .cd-card')
      ?.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    document.documentElement.dispatchEvent(new MouseEvent("mouseleave"));
    const near = [...svg.querySelectorAll<SVGGElement>(".cd-node.is-near")].map(
      (n) => n.dataset.id,
    );
    expect(near.sort()).toEqual(["api", "db", "ui"]);
  });

  it("fades the edges that hide cards and makes an overflowing scroller focusable", async () => {
    const { container, diagram } = setup();
    const svg = diagram(container, SPEC);
    const scroller = svg.parentElement as HTMLElement;
    expect(scroller.hasAttribute("tabindex")).toBe(false);
    const layout = (scrollLeft: number) => {
      for (const [name, value] of Object.entries({
        scrollWidth: 1000,
        clientWidth: 600,
        scrollLeft,
      })) {
        Object.defineProperty(scroller, name, { configurable: true, value });
      }
    };
    const scrollTo = async (scrollLeft: number) => {
      layout(scrollLeft);
      scroller.dispatchEvent(new Event("scroll"));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    };
    await scrollTo(0);
    expect(scroller.className).toBe("cd-scroll fade-right");
    expect(scroller.tabIndex).toBe(0);
    expect(scroller.getAttribute("role")).toBe("region");
    expect(scroller.getAttribute("aria-label")).toBe("Diagram, scrolls sideways");
    await scrollTo(200);
    expect(scroller.className).toBe("cd-scroll fade-right fade-left");
    await scrollTo(400);
    expect(scroller.className).toBe("cd-scroll fade-left");
  });

  it("never cuts an identifier title that fits the widest card", () => {
    const { container, diagram } = setup(1200);
    const svg = diagram(container, {
      nodes: [
        { id: "a", label: "restart_continuations", icon: "x", detail: "Reprend les tours" },
        { id: "b", label: "settings_store" },
      ],
      edges: [{ from: "a", to: "b" }],
    });
    const labels = [...svg.querySelectorAll(".cd-label")].map((text) => text.textContent);
    expect(labels).toEqual(["restart_continuations", "settings_store"]);
  });

  it("scrolls sideways instead of shrinking text below a legible scale", () => {
    const { container, diagram } = setup(120);
    const svg = diagram(container, {
      nodes: ["a", "b", "c", "d"].map((id) => ({ id, label: `Wide node ${id}` })),
      edges: [
        { from: "a", to: "b" },
        { from: "a", to: "c" },
        { from: "a", to: "d" },
      ],
    });
    const [, , width] = (svg.getAttribute("viewBox") ?? "").split(" ").map(Number);
    expect(Number(svg.getAttribute("width"))).toBe(Math.round((width ?? 0) * 0.85));
  });

  it("draws the kit's icons when the document carries them, and none otherwise", () => {
    const { win, container, diagram } = setup();
    const svg = diagram(container, SPEC);
    expect(svg.querySelector(".cd-icon")).toBeNull();
    win.cadencr = {
      ...win.cadencr,
      icon: (name) =>
        name === "message-square"
          ? document.createElementNS("http://www.w3.org/2000/svg", "svg")
          : null,
    };
    const withIcons = diagram(container, SPEC);
    expect(withIcons.querySelectorAll(".cd-icon")).toHaveLength(1);
    expect(withIcons.querySelector('.cd-node[data-id="ui"] .cd-icon-chip')).not.toBeNull();
  });

  it("disposes the diagram drawn before in the same container", () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const { container, diagram } = setup();
    const first = diagram(container, SPEC);
    expect(FakeResizeObserver.live.size).toBe(1);
    hover(first, "cli");
    const second = diagram(container, SPEC);
    expect(FakeResizeObserver.live.size).toBe(1);
    expect(container.contains(first)).toBe(false);
    // The first diagram's window and document listeners are gone.
    window.dispatchEvent(new Event("blur"));
    document.documentElement.dispatchEvent(new MouseEvent("mouseleave"));
    expect(first.classList).toContain("is-focused");
    hover(second, "cli");
    window.dispatchEvent(new Event("blur"));
    expect(second.classList).not.toContain("is-focused");
    // A spec that fails leaves the live diagram in place and working.
    expect(() => diagram(container, { nodes: [] })).toThrow("at least one node");
    expect(FakeResizeObserver.live.size).toBe(1);
  });

  it("resizes without drawing anew while the chosen layout stays the same", async () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const { container, diagram } = setup(1200);
    const svg = diagram(container, SPEC);
    const card = svg.querySelector(".cd-node");
    Object.defineProperty(container, "clientWidth", { configurable: true, value: 1100 });
    await FakeResizeObserver.resize();
    expect(svg.querySelector(".cd-node")).toBe(card);
    hover(svg, "cli");
    // Narrow enough for another layout: drawn anew, the hover carried over.
    Object.defineProperty(container, "clientWidth", { configurable: true, value: 200 });
    await FakeResizeObserver.resize();
    expect(svg.querySelector(".cd-node")).not.toBe(card);
    expect(svg.classList).toContain("is-focused");
    expect(nearIds(svg)).toEqual(["api", "cli"]);
  });

  it("touches no card while the pointer stays on the same one", () => {
    const { container, diagram } = setup();
    const svg = diagram(container, SPEC);
    hover(svg, "cli");
    // A marker the emphasis would overwrite if it ran again.
    const cli = svg.querySelector('.cd-node[data-id="cli"]');
    cli?.classList.remove("is-near");
    hover(svg, "cli", ".cd-label");
    expect(cli?.classList).not.toContain("is-near");
    hover(svg, "api");
    expect(nearIds(svg)).toEqual(["api", "cli", "db", "ui"]);
  });

  it("plays the entrance unless the frame turns animations off", () => {
    const { container, diagram } = setup();
    expect(diagram(container, SPEC).classList).toContain("is-entering");
    document.documentElement.setAttribute("data-animations", "off");
    expect(diagram(container, SPEC).classList).not.toContain("is-entering");
  });

  it("throws a clear error for bad input", () => {
    const { container, diagram } = setup();
    expect(() => diagram("#missing", SPEC)).toThrow(
      "cadencr.diagram: the first argument must be an element",
    );
    expect(() =>
      diagram(container, { nodes: [{ id: "a" }], edges: [{ from: "a", to: "z" }] }),
    ).toThrow('points to unknown node "z"');
  });
});
