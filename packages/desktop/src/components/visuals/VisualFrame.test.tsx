import { describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@/test-utils";
import type { VisualTheme } from "@/lib/visuals/live-theme";
import { VisualFrame } from "./VisualFrame";

vi.mock("@/lib/visuals/visual-assets", () => ({
  loadVisualAssets: vi.fn(async () => ({
    fontDataUrl: "data:font/woff2;base64,AA==",
    libraries: {},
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
}

/** happy-dom gives frames no browsing context: stand one in for the shell's window. */
function stubFrameWindow(): FakeFrameWindow {
  const frame = screen.getByTitle("Agent visual");
  const fake: FakeFrameWindow = { postMessage: vi.fn() };
  Object.defineProperty(frame, "contentWindow", {
    value: fake,
    configurable: true,
  });
  return fake;
}

function postFrom(source: unknown, data: unknown) {
  act(() => {
    const event = new MessageEvent("message", { data });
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
    postFrom(frame, { type: "cadencr-visual:ready" });
    await waitFor(() => expect(frame.postMessage).toHaveBeenCalledTimes(1));
    const [message, target] = frame.postMessage.mock.calls[0] as [
      { type: string; html: string },
      string,
    ];
    expect(target).toBe("*");
    expect(message.type).toBe("cadencr-visual:render");
    expect(message.html).toContain("<p>hello</p>");
    expect(message.html).toContain("--background: #101010;");
  });

  it("names each loading step: libraries, then the first paint", async () => {
    render(<VisualFrame html={'<script src="cadencr:d3"></script>'} theme={THEME} />);
    const frame = stubFrameWindow();
    expect(screen.getByText("Loading d3…")).toBeInTheDocument();
    postFrom(frame, { type: "cadencr-visual:ready" });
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
