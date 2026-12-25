import { describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@/test-utils";
import type { VisualTheme } from "@/lib/visuals/live-theme";
import { rememberedHeight } from "@/lib/visuals/height-cache";
import { loadVisualAssets } from "@/lib/visuals/visual-assets";
import { VisualFrame } from "./VisualFrame";

vi.mock("@/lib/visuals/visual-assets", () => ({
  loadVisualAssets: vi.fn(async () => ({
    fontDataUrl: "data:font/woff2;base64,AA==",
    libraries: {},
    icons: {},
  })),
}));
vi.mock("@/lib/visuals/visual-protocol", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/visuals/visual-protocol")>()),
  visualFrameSrc: () => "about:blank",
}));

const THEME: VisualTheme = {
  key: "1",
  snapshot: {
    id: "cadencr-dark",
    appearance: "dark",
    tokens: { background: "#101010" },
  },
  fontSans: "sans-serif",
  fontMono: "monospace",
};

interface FakeFrameWindow {
  postMessage: ReturnType<typeof vi.fn>;
  port: { postMessage: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
}

/** happy-dom gives frames no browsing context: stand one in for the shell's window. */
function stubFrameWindow(): FakeFrameWindow {
  const frame = screen.getByTitle("Agent visual");
  const fake: FakeFrameWindow = {
    postMessage: vi.fn(),
    port: { postMessage: vi.fn(), close: vi.fn() },
  };
  Object.defineProperty(frame, "contentWindow", {
    value: fake,
    configurable: true,
  });
  return fake;
}

/** Whether a rendered document's root turns the kit's entrance motion off. */
const MOTION_OFF = /<html[^>]*\sdata-animations="off"/;

/** The document the frame renders once the shell says it is ready. */
async function renderedDocument(frame: FakeFrameWindow): Promise<string> {
  postFrom(frame, { type: "cadencr-visual:port-ready" }, [frame.port]);
  await waitFor(() => expect(frame.port.postMessage).toHaveBeenCalled());
  const [message] = frame.port.postMessage.mock.calls[0] as [{ html: string }];
  return message.html;
}

function postFrom(source: unknown, data: unknown, ports: unknown[] = [], origin = "null") {
  act(() => {
    const event = new MessageEvent("message", { data, origin });
    Object.defineProperty(event, "ports", { value: ports });
    Object.defineProperty(event, "source", { value: source });
    window.dispatchEvent(event);
  });
}

describe("VisualFrame", () => {
  it("drops a visual's action when the user never comes into it", () => {
    vi.useFakeTimers();
    try {
      const onAction = vi.fn();
      render(<VisualFrame html="<p>hello</p>" theme={THEME} onAction={onAction} />);
      const frame = stubFrameWindow();
      postFrom(frame, {
        type: "cadencr-visual:action",
        name: "openFile",
        params: { path: "src/a.ts" },
      });
      act(() => vi.advanceTimersByTime(1100));
      act(() => screen.getByTitle("Agent visual").focus());
      act(() => vi.advanceTimersByTime(100));
      expect(onAction).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("hands over an action once the click that sent it focuses the frame", async () => {
    const onAction = vi.fn();
    render(<VisualFrame html="<p>hello</p>" theme={THEME} onAction={onAction} />);
    const frame = stubFrameWindow();
    const action = {
      type: "cadencr-visual:action",
      name: "openFile",
      params: { path: "src/a.ts", line: 3 },
    };
    // The frame's message can arrive before the parent sees the focus move.
    postFrom(frame, action);
    act(() => screen.getByTitle("Agent visual").focus());
    await waitFor(() => expect(onAction).toHaveBeenCalledWith(action));
    // Only `openFile` crosses the bridge: a visual cannot answer the agent.
    act(() => screen.getByTitle("Agent visual").focus());
    postFrom(frame, { ...action, name: "submit", params: { values: { a: "hi" } } });
    postFrom(frame, { ...action, name: "sendToTerminal" });
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("needs a new click for each action: delivering one takes the focus back", async () => {
    vi.useFakeTimers();
    try {
      const onAction = vi.fn();
      render(<VisualFrame html="<p>hello</p>" theme={THEME} onAction={onAction} />);
      const frame = stubFrameWindow();
      const element = screen.getByTitle("Agent visual");
      const action = { type: "cadencr-visual:action", name: "openFile", params: { path: "a.ts" } };
      act(() => element.focus());
      postFrom(frame, action);
      expect(onAction).toHaveBeenCalledTimes(1);
      expect(document.activeElement).not.toBe(element);
      // A timer inside the visual firing later, with no click: dropped.
      postFrom(frame, action);
      act(() => vi.advanceTimersByTime(1100));
      expect(onAction).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers the shell's ready with the assembled document", async () => {
    render(<VisualFrame html="<p>hello</p>" theme={THEME} />);
    const frame = stubFrameWindow();
    postFrom(frame, { type: "cadencr-visual:port-ready" }, [frame.port]);
    await waitFor(() => expect(frame.port.postMessage).toHaveBeenCalledTimes(1));
    const [message] = frame.port.postMessage.mock.calls[0] as [{ type: string; html: string }];
    expect(frame.port.close).toHaveBeenCalledOnce();
    expect(frame.postMessage).not.toHaveBeenCalled();
    expect(message.type).toBe("cadencr-visual:render");
    expect(message.html).toContain("<p>hello</p>");
    expect(message.html).toContain("--background: #101010;");
  });

  it("requires a single port from the opaque frame and ignores replacement ports", async () => {
    render(<VisualFrame html="<p>private</p>" theme={THEME} />);
    const frame = stubFrameWindow();
    const other = { postMessage: vi.fn(), close: vi.fn() };
    const ready = { type: "cadencr-visual:port-ready" };
    postFrom(frame, ready);
    postFrom({}, ready, [other]);
    postFrom(frame, ready, [other], "https://example.org");
    postFrom(frame, ready, [other, other]);
    expect(await renderedDocument(frame)).toContain("<p>private</p>");
    postFrom(frame, ready, [other]);
    expect(other.postMessage).not.toHaveBeenCalled();
    expect(frame.postMessage).not.toHaveBeenCalled();
  });

  it("renders again, without entrance motion, in the new window a move gives the frame", async () => {
    render(<VisualFrame html="<p>moved</p>" theme={THEME} />);
    const before = stubFrameWindow();
    expect(await renderedDocument(before)).not.toMatch(MOTION_OFF);
    postFrom(before, { type: "cadencr-visual:size", height: 200 });

    // Moved in the page: the browser empties the frame and loads the shell in a new window.
    const after = stubFrameWindow();
    const moved = await renderedDocument(after);
    expect(moved).toContain("<p>moved</p>");
    expect(moved).toMatch(MOTION_OFF);
    expect(screen.getByTitle("Agent visual")).toHaveStyle({ height: "200px" });

    // Its tab is hidden: no layout to measure, the height it had holds its place.
    postFrom(after, { type: "cadencr-visual:size", height: 0 });
    expect(screen.getByTitle("Agent visual")).toHaveStyle({ height: "200px" });
    expect(rememberedHeight("<p>moved</p>")).toBe(200);

    // That window got its document: navigating it does not get another one.
    const other = { postMessage: vi.fn(), close: vi.fn() };
    postFrom(after, { type: "cadencr-visual:port-ready" }, [other]);
    await act(async () => {});
    expect(other.postMessage).not.toHaveBeenCalled();
  });

  it("gives the document to the last window only of a frame moved while it was prepared", async () => {
    render(<VisualFrame html="<p>early</p>" theme={THEME} />);
    const before = stubFrameWindow();
    postFrom(before, { type: "cadencr-visual:port-ready" }, [before.port]);
    const after = stubFrameWindow();
    expect(await renderedDocument(after)).toContain("<p>early</p>");
    expect(before.port.postMessage).not.toHaveBeenCalled();
    expect(before.port.close).toHaveBeenCalled();
  });

  it("names each loading step: libraries, then the first paint", async () => {
    render(<VisualFrame html={'<script src="cadencr:d3"></script>'} theme={THEME} />);
    const frame = stubFrameWindow();
    expect(screen.getByText("Loading d3…")).toBeInTheDocument();
    postFrom(frame, { type: "cadencr-visual:port-ready" }, [frame.port]);
    expect(await screen.findByText("Rendering visual…")).toBeInTheDocument();
    postFrom(frame, { type: "cadencr-visual:size", height: 120 });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("collapses a visual that failed before painting to its error", () => {
    render(<VisualFrame html="<p>broken</p>" theme={THEME} />);
    const frame = stubFrameWindow();
    postFrom(frame, { type: "cadencr-visual:error", message: "boom" });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByTitle("Agent visual")).toHaveStyle({ height: "0px" });
  });

  it("sizes the frame to the reported height, capped, and drops the loader", () => {
    render(<VisualFrame html="<p>size</p>" theme={THEME} />);
    const frame = stubFrameWindow();
    expect(screen.getByText("Preparing visual…")).toBeInTheDocument();
    postFrom(frame, { type: "cadencr-visual:size", height: 321 });
    expect(screen.getByTitle("Agent visual")).toHaveStyle({ height: "321px" });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    postFrom(frame, { type: "cadencr-visual:size", height: 99_999 });
    expect(screen.getByTitle("Agent visual")).toHaveStyle({ height: "1600px" });
  });

  it("shows a visual barely over the cap whole, without a fade or a button", () => {
    render(<VisualFrame html="<p>just over</p>" theme={THEME} />);
    const frame = stubFrameWindow();
    postFrom(frame, { type: "cadencr-visual:size", height: 1602 });
    expect(screen.getByTitle("Agent visual")).toHaveStyle({ height: "1602px" });
    expect(screen.getByTitle("Agent visual").style.maskImage).toBe("");
    expect(screen.queryByRole("button", { name: "Show the whole visual" })).not.toBeInTheDocument();
  });

  it("fades a visual cut at the cap and shows all of it on request", async () => {
    const { user } = render(<VisualFrame html="<p>tall</p>" theme={THEME} />);
    const frame = stubFrameWindow();
    postFrom(frame, { type: "cadencr-visual:size", height: 1200 });
    expect(screen.queryByRole("button", { name: "Show the whole visual" })).not.toBeInTheDocument();
    expect(screen.getByTitle("Agent visual").style.maskImage).toBe("");

    postFrom(frame, { type: "cadencr-visual:size", height: 2400 });
    expect(screen.getByTitle("Agent visual")).toHaveStyle({ height: "1600px" });
    expect(screen.getByTitle("Agent visual").style.maskImage).toContain("linear-gradient");

    await user.click(screen.getByRole("button", { name: "Show the whole visual" }));
    expect(screen.getByTitle("Agent visual")).toHaveStyle({ height: "2400px" });
    expect(screen.getByTitle("Agent visual").style.maskImage).toBe("");
    expect(screen.queryByRole("button", { name: "Show the whole visual" })).not.toBeInTheDocument();
  });

  it("stops scrolling inside a clipped visual and scrolls again once expanded", async () => {
    const { user } = render(<VisualFrame html="<p>scroll</p>" theme={THEME} />);
    const frame = stubFrameWindow();
    const element = screen.getByTitle("Agent visual");
    postFrom(frame, { type: "cadencr-visual:size", height: 1200 });
    expect(element).not.toHaveAttribute("scrolling");
    postFrom(frame, { type: "cadencr-visual:size", height: 2400 });
    expect(element).toHaveAttribute("scrolling", "no");
    await user.click(screen.getByRole("button", { name: "Show the whole visual" }));
    expect(element).not.toHaveAttribute("scrolling");
  });

  it("keeps a visual sized from the viewport from growing forever once expanded", async () => {
    const { user } = render(<VisualFrame html="<p>100vh</p>" theme={THEME} />);
    const frame = stubFrameWindow();
    postFrom(frame, { type: "cadencr-visual:size", height: 2400 });
    await user.click(screen.getByRole("button", { name: "Show the whole visual" }));
    postFrom(frame, { type: "cadencr-visual:size", height: 99_999 });
    const element = screen.getByTitle("Agent visual");
    expect(element).toHaveStyle({ height: "16000px" });
    // Past the ceiling the frame scrolls, without a fade over content it cannot show.
    expect(element).not.toHaveAttribute("scrolling");
    expect(element.style.maskImage).toBe("");
  });

  it("stays expanded, at its full height, when it mounts again", async () => {
    const html = "<p>remount</p>";
    const first = render(<VisualFrame html={html} theme={THEME} />);
    postFrom(stubFrameWindow(), { type: "cadencr-visual:size", height: 2400 });
    await first.user.click(screen.getByRole("button", { name: "Show the whole visual" }));
    first.unmount();

    render(<VisualFrame html={html} theme={{ ...THEME, key: "2" }} />);
    // Before the visual reports anything: no jump from the clipped height.
    expect(screen.getByTitle("Agent visual")).toHaveStyle({ height: "2400px" });
    postFrom(stubFrameWindow(), { type: "cadencr-visual:size", height: 2400 });
    expect(screen.getByTitle("Agent visual")).toHaveStyle({ height: "2400px" });
    expect(screen.queryByRole("button", { name: "Show the whole visual" })).not.toBeInTheDocument();
  });

  it("holds the room of an expanded version before its source is fetched again", async () => {
    const alias = "visual-artifact:v:1";
    const { user } = render(<VisualFrame html="<p>v</p>" theme={THEME} heightAlias={alias} />);
    postFrom(stubFrameWindow(), { type: "cadencr-visual:size", height: 2400 });
    expect(rememberedHeight(alias)).toBe(1600);
    await user.click(screen.getByRole("button", { name: "Show the whole visual" }));
    expect(rememberedHeight(alias)).toBe(2400);
  });

  it("plays entrance motion on the first paint only", async () => {
    const html = "<p>motion</p>";
    const first = render(<VisualFrame html={html} theme={THEME} />);
    const firstFrame = stubFrameWindow();
    expect(await renderedDocument(firstFrame)).not.toMatch(MOTION_OFF);
    postFrom(firstFrame, { type: "cadencr-visual:size", height: 200 });
    first.unmount();

    // Scrolled back into view, or a new theme: it painted before.
    const second = render(<VisualFrame html={html} theme={THEME} />);
    expect(await renderedDocument(stubFrameWindow())).toMatch(MOTION_OFF);
    second.unmount();

    render(<VisualFrame html="<p>fresh fullscreen</p>" theme={THEME} variant="fullscreen" />);
    expect(await renderedDocument(stubFrameWindow())).toMatch(MOTION_OFF);
  });

  it("plays no entrance motion when the app's animations are off", async () => {
    document.documentElement.dataset.animations = "off";
    try {
      render(<VisualFrame html="<p>still</p>" theme={THEME} />);
      expect(await renderedDocument(stubFrameWindow())).toMatch(MOTION_OFF);
    } finally {
      delete document.documentElement.dataset.animations;
    }
  });

  it("loads only the icons the visual names", () => {
    render(
      <VisualFrame
        html={
          '<i data-icon="check"></i><p>x marks the code</p><script>cadencr.icon("bug")</script>'
        }
        theme={THEME}
      />,
    );
    expect(loadVisualAssets).toHaveBeenLastCalledWith([], ["check", "bug"]);
  });

  it("surfaces script errors once each", () => {
    render(<VisualFrame html="<p>errors</p>" theme={THEME} />);
    const frame = stubFrameWindow();
    postFrom(frame, {
      type: "cadencr-visual:error",
      message: "d3 is not defined",
    });
    postFrom(frame, {
      type: "cadencr-visual:error",
      message: "d3 is not defined",
    });
    expect(screen.getAllByText("Visual error: d3 is not defined")).toHaveLength(1);
  });

  it("ignores messages from other windows", () => {
    render(<VisualFrame html="<p>other</p>" theme={THEME} />);
    stubFrameWindow();
    postFrom(window, { type: "cadencr-visual:error", message: "spoofed" });
    expect(screen.queryByText(/spoofed/)).not.toBeInTheDocument();
  });

  it("fills its container in fullscreen mode and forwards Escape from the iframe", () => {
    const onEscape = vi.fn();
    render(<VisualFrame html="<p>fs</p>" theme={THEME} variant="fullscreen" onEscape={onEscape} />);
    const frame = stubFrameWindow();
    postFrom(frame, { type: "cadencr-visual:size", height: 321 });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByTitle("Agent visual").style.height).toBe("");

    postFrom(window, { type: "cadencr-visual:escape" });
    expect(onEscape).not.toHaveBeenCalled();

    postFrom(frame, { type: "cadencr-visual:escape" });
    expect(onEscape).toHaveBeenCalledOnce();
  });
});
