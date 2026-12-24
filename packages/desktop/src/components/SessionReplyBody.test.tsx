import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionReplyBody, SessionReplyFoldProvider } from "@/components/SessionReplyBody";
import { registerTranscript } from "@/components/transcript-list/transcript-registry";
import { TranscriptScroll } from "@/components/transcript-list/transcript-scroll";
import {
  sessionReplyKey,
  useSessionReplyExpansionStore,
} from "@/stores/session-reply-expansion-store";
import type { AgentBlockData } from "@/types/agent-block";

const LONG = Array.from({ length: 30 }, (_, index) => `Line ${index}`).join("\n\n");
const block: AgentBlockData = { id: "msg-7", type: "user_message", content: "" };

let height = 0;
let width = 600;
let resized: (() => void) | undefined;

function reply(body: string) {
  return (
    <SessionReplyFoldProvider block={block}>
      <SessionReplyBody body={body} />
    </SessionReplyFoldProvider>
  );
}

const toggle = () => screen.queryByRole("button", { name: /^Show/ });

beforeEach(() => {
  width = 600;
  useSessionReplyExpansionStore.setState({ expanded: new Set() });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(() => width);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe(): void {}
      disconnect(): void {}
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("SessionReplyBody", () => {
  it("leaves a short reply whole, without a toggle", () => {
    height = 180;
    render(reply(LONG));
    expect(toggle()).toBeNull();
  });

  it("folds a long reply and opens it on demand", async () => {
    height = 900;
    const user = userEvent.setup();
    const { container } = render(reply(LONG));
    expect(toggle()).toHaveTextContent("Show all");
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(container.querySelector(".max-h-40")).not.toBeNull();

    await user.click(screen.getByRole("button", { name: "Show all" }));
    expect(toggle()).toHaveTextContent("Show less");
    expect(container.querySelector(".max-h-40")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Show less" }));
    expect(container.querySelector(".max-h-40")).not.toBeNull();
  });

  it("opens from a click anywhere on the folded card, and never folds from one", async () => {
    height = 900;
    const user = userEvent.setup();
    render(reply(LONG));
    await user.click(screen.getByText("Line 1"));
    expect(toggle()).toHaveTextContent("Show less");
    await user.click(screen.getByText("Line 1"));
    expect(toggle()).toHaveTextContent("Show less");
  });

  it("stays folded when a link is clicked or text is selected", async () => {
    height = 900;
    const user = userEvent.setup();
    render(reply(`[the docs](https://example.com)\n\n${LONG}`));
    await user.click(screen.getByText("the docs"));
    expect(toggle()).toHaveTextContent("Show all");

    const selection = vi.spyOn(document, "getSelection");
    selection.mockReturnValue({ isCollapsed: false } as Selection);
    fireEvent.click(screen.getByText("Line 1"));
    expect(toggle()).toHaveTextContent("Show all");
  });

  it("stays open when its row remounts", async () => {
    height = 900;
    const { unmount } = render(reply(LONG));
    await userEvent.click(screen.getByRole("button", { name: "Show all" }));
    unmount();
    render(reply(LONG));
    expect(toggle()).toHaveTextContent("Show less");
  });

  it("folds once late content or a narrower column makes it tall", () => {
    height = 100;
    render(reply("Short text"));
    expect(toggle()).toBeNull();
    height = 900;
    act(() => resized?.());
    expect(toggle()).toHaveTextContent("Show all");
  });

  it("stays folded while its tab is hidden, laid out at no size", () => {
    height = 900;
    render(reply(LONG));
    height = 0;
    width = 0;
    act(() => resized?.());
    expect(toggle()).toHaveTextContent("Show all");
  });

  it("folds a text too long for any width without reading the layout", () => {
    const read = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(900);
    render(reply("word ".repeat(600)));
    expect(toggle()).toHaveTextContent("Show all");
    expect(read).not.toHaveBeenCalled();
  });

  it("measures a long text whose fence may draw short", () => {
    height = 100;
    render(reply(`\`\`\`text\n${"word ".repeat(600)}\n\`\`\``));
    expect(toggle()).toBeNull();
  });

  it("opens when the browser scrolls hidden content into view", () => {
    height = 900;
    const { container } = render(reply(LONG));
    const clip = container.querySelector(".max-h-40");
    if (!clip) throw new Error("the reply is not folded");
    fireEvent.scroll(clip);
    expect(toggle()).toHaveTextContent("Show less");
  });

  it("never folds outside a transcript row", () => {
    height = 900;
    render(<SessionReplyBody body={LONG} />);
    expect(toggle()).toBeNull();
  });

  it("keeps replies of two machines apart", () => {
    expect(sessionReplyKey(null, block)).not.toBe(sessionReplyKey("node-a", block));
  });
});

describe("folding a reply back from its foot", () => {
  beforeEach(() => {
    height = 900;
  });

  /** Folds a reply sitting at `top..bottom` of a 0..800 view. */
  function foldAt(place: { top: number; bottom: number }) {
    useSessionReplyExpansionStore.setState({ expanded: new Set([sessionReplyKey(null, block)]) });
    render(<div data-transcript-scroller>{reply(LONG)}</div>);
    const button = screen.getByRole("button", { name: "Show less" });
    const scroller = button.closest<HTMLElement>("[data-transcript-scroller]");
    const card = button.parentElement;
    if (!scroller || !card) throw new Error("the reply is not in a scroller");
    const transcript = new TranscriptScroll();
    vi.spyOn(transcript, "scroller", "get").mockReturnValue(scroller);
    const moves: string[] = [];
    vi.spyOn(transcript, "scrollBy").mockImplementation((delta) => {
      moves.push(`scroll ${delta}`);
    });
    vi.spyOn(transcript, "holdElement").mockImplementation((element) => {
      moves.push(element === card ? "hold the card" : "hold something else");
    });
    registerTranscript(scroller, transcript);
    scroller.getBoundingClientRect = () => new DOMRect(0, 0, 600, 800);
    card.getBoundingClientRect = () => new DOMRect(0, place.top, 600, place.bottom - place.top);
    fireEvent.click(button);
    return moves;
  }

  it("brings a hidden top into view, and holds it there while the reply folds", () => {
    // To a quarter of the view.
    expect(foldAt({ top: -100, bottom: 1500 })).toEqual(["scroll -300", "hold the card"]);
    expect(toggle()).toHaveTextContent("Show all");
  });

  it("folds in place a reply whose top is on screen", () => {
    expect(foldAt({ top: 40, bottom: 700 })).toEqual([]);
    expect(toggle()).toHaveTextContent("Show all");
  });
});
