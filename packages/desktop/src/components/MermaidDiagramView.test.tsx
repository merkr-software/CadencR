// @vitest-environment jsdom
// jsdom: the SVG's viewBox must be parsed to size the diagram.
import { describe, it, expect, vi } from "vitest";
import { act, fireEvent, render, screen } from "@/test-utils";
import { DiagramPhonePreview, DiagramViewport, useDiagram } from "./MermaidDiagramView";
import FullscreenDiagram from "./visuals/FullscreenDiagram";

const SVG =
  '<svg viewBox="0 0 200 100" data-testid="diagram-svg"><rect width="200" height="100" /></svg>';
const TALL =
  '<svg viewBox="0 0 200 900" data-testid="diagram-svg"><rect width="200" height="900" /></svg>';

function Inline({ svg }: { svg: string }) {
  return <DiagramViewport diagram={useDiagram(svg, "width")} />;
}

function Preview({ svg, onExpand }: { svg: string; onExpand: () => void }) {
  return <DiagramPhonePreview diagram={useDiagram(svg, "preview")} onExpand={onExpand} />;
}

function Fullscreen({ svg, onClose = () => {} }: { svg: string; onClose?: () => void }) {
  return <FullscreenDiagram svg={svg} code="graph TD" label="Diagram" onClose={onClose} />;
}

function content(): HTMLElement {
  const wrapper = screen.getByTestId("diagram-svg").parentElement;
  if (!wrapper) throw new Error("diagram wrapper missing");
  return wrapper;
}

function viewport(): HTMLElement {
  const parent = content().parentElement;
  if (!parent) throw new Error("no viewport");
  return parent;
}

/** A trackpad pinch: a ctrl-modified wheel over the viewport. */
function pinchWheel(target: Element): WheelEvent {
  const event = new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, cancelable: true });
  act(() => void target.dispatchEvent(event));
  return event;
}

describe("DiagramViewport", () => {
  it("scrolls inside the message and zooms with a trackpad pinch", () => {
    render(<Inline svg={SVG} />);
    expect(viewport()).toHaveClass("overflow-auto", "max-h-[32rem]");
    const before = content().style.width;
    expect(pinchWheel(viewport()).defaultPrevented).toBe(true);
    expect(content().style.width).not.toBe(before);
  });
});

describe("FullscreenDiagram", () => {
  it("zooms from its header and from the keyboard", () => {
    render(<Fullscreen svg={SVG} />);
    const width = () => content().style.width;
    const fitted = width();
    fireEvent.click(screen.getByTitle("Zoom in (+)"));
    expect(width()).not.toBe(fitted);
    fireEvent.click(screen.getByTitle("Reset zoom (0)"));
    expect(width()).toBe(fitted);
    fireEvent.keyDown(content(), { key: "+" });
    expect(width()).not.toBe(fitted);
    fireEvent.keyDown(content(), { key: "0" });
    expect(width()).toBe(fitted);
  });

  it("takes the focus as it opens, so its keys work at once", () => {
    render(<Fullscreen svg={SVG} />);
    const fitted = content().style.width;
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "+" });
    expect(content().style.width).not.toBe(fitted);
  });

  it("keeps its zoom while its source shows", async () => {
    render(<Fullscreen svg={SVG} />);
    fireEvent.click(screen.getByTitle("Zoom in (+)"));
    const zoomed = content().style.width;
    fireEvent.click(screen.getByTitle("View source"));
    expect(screen.queryByTitle("Zoom in (+)")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTitle("View diagram"));
    expect(content().style.width).toBe(zoomed);
  });

  it("fills the window, pans with a finger and closes from its header", () => {
    const onClose = vi.fn();
    render(<Fullscreen svg={TALL} onClose={onClose} />);
    expect(viewport()).toHaveClass("touch-pan-x", "touch-pan-y", "overflow-auto");
    expect(screen.getByText("Esc to close")).toHaveAttribute("data-kbd-hint");
    fireEvent.click(screen.getByTitle("Exit full screen (Esc)"));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("DiagramPhonePreview", () => {
  it("clips a tall diagram under a fade, with no inner scroll and no wheel zoom", () => {
    const { container } = render(<Preview svg={TALL} onExpand={() => {}} />);
    expect(viewport()).toHaveClass("overflow-hidden", "max-h-60");
    expect(viewport()).not.toHaveClass("overflow-auto");
    expect(container.querySelector('[data-rich-fade="bottom"]')).toBeInTheDocument();
    expect(pinchWheel(viewport()).defaultPrevented).toBe(false);
  });

  it("opens full screen from a tap", () => {
    const onExpand = vi.fn();
    render(<Preview svg={SVG} onExpand={onExpand} />);
    fireEvent.click(screen.getByTestId("diagram-svg"));
    expect(onExpand).toHaveBeenCalledOnce();
  });
});

it.each([
  ["inline", Inline],
  ["fullscreen", Fullscreen],
])("sanitizes the final SVG in %s view", (_name, View) => {
  const svg =
    '<svg data-testid="safe-svg" onload="alert(1)"><script>alert(1)</script><foreignObject><div>hostile HTML</div></foreignObject><text onclick="alert(1)">Label</text><image href="https://evil.test/image" /></svg>';
  const { container } = render(<View svg={svg} />);
  const diagram = screen.getByTestId("safe-svg");
  expect(diagram.querySelector("script, foreignObject")).toBeNull();
  expect(diagram.innerHTML).not.toMatch(/onload|onclick|https:\/\/evil/);
  expect(container.textContent).toContain("Label");
});
