import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@/test-utils";
import { LinkRoutingContext, type LinkRouting } from "@/components/links/LinkRoutingContext";
import { MarkdownLink } from "./markdown-link";

const openInEditor = vi.hoisted(() => ({ current: null as null | ReturnType<typeof vi.fn> }));
vi.mock("@/components/diff/OpenDiffInEditorContext", () => ({
  useOpenDiffInEditor: () => openInEditor.current,
  useRevealFileInFileManager: () => null,
}));

function renderRouted(href: string): LinkRouting {
  const routing: LinkRouting = {
    activate: vi.fn(),
    activateConversation: vi.fn(async () => undefined),
    setHoverLink: vi.fn(),
  };
  render(
    <LinkRoutingContext.Provider value={routing}>
      <p>
        See <MarkdownLink href={href}>the docs</MarkdownLink>
        <span>for details</span>
      </p>
    </LinkRoutingContext.Provider>,
  );
  return routing;
}

function select(node: Node): void {
  const range = document.createRange();
  range.selectNodeContents(node);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
}

describe("MarkdownLink", () => {
  afterEach(() => {
    window.getSelection()?.removeAllRanges();
  });

  it("opens a web link on a plain click or tap, without a modifier", () => {
    const routing = renderRouted("https://example.com/docs");
    const link = screen.getByRole("link", { name: "the docs" });

    // `false` = default prevented: the app window itself must not navigate.
    expect(fireEvent.click(link)).toBe(false);
    expect(routing.activate).toHaveBeenCalledWith("https://example.com/docs");
  });

  it("does not open when the click ends a drag-selection of the link text", () => {
    const routing = renderRouted("https://example.com/docs");
    const link = screen.getByRole("link", { name: "the docs" });
    select(link);

    fireEvent.click(link);

    expect(routing.activate).not.toHaveBeenCalled();
  });

  it("opens even when an unrelated selection exists elsewhere", () => {
    const routing = renderRouted("https://example.com/docs");
    select(screen.getByText("for details"));

    fireEvent.click(screen.getByRole("link", { name: "the docs" }));

    expect(routing.activate).toHaveBeenCalledTimes(1);
  });

  it.each(["mailto:team@example.com", "#user-content-fn-1", "docs/setup.md"])(
    "keeps the non-web link %s inert on a plain click, routed on Cmd/Ctrl+Click",
    (href) => {
      const routing = renderRouted(href);
      const link = screen.getByRole("link", { name: "the docs" });

      expect(fireEvent.click(link)).toBe(false);
      expect(routing.activate).not.toHaveBeenCalled();

      fireEvent.click(link, { metaKey: true });
      expect(routing.activate).toHaveBeenCalledWith(href);
    },
  );

  it("names a web link's destination and marks it external", () => {
    renderRouted("https://example.com/docs");
    const link = screen.getByRole("link", { name: "the docs" });
    expect(link).toHaveAttribute("title", "https://example.com/docs");
    expect(link.querySelector("svg")).not.toBeNull();
  });

  it("joins the external mark to the label so it never wraps alone", () => {
    renderRouted("https://example.com/docs");
    const link = screen.getByRole("link", { name: "the docs" });
    const mark = link.querySelector("svg")?.parentElement;
    expect(mark?.textContent).toBe("\u2060");
    expect(mark?.firstChild?.nodeType).toBe(Node.TEXT_NODE);
  });

  it("leaves a web link that wraps an image unmarked", () => {
    render(
      <MarkdownLink href="https://example.com/retrigger" wrapsImage>
        <img alt="Retrigger" src="data:image/png;base64,AA==" />
      </MarkdownLink>,
    );
    const link = screen.getByRole("link", { name: "Retrigger" });
    expect(link).toHaveAttribute("title", "https://example.com/retrigger");
    expect(link.querySelector("svg")).toBeNull();
  });

  it("leaves non-web links unmarked", () => {
    renderRouted("mailto:team@example.com");
    const link = screen.getByRole("link", { name: "the docs" });
    expect(link).not.toHaveAttribute("title");
    expect(link.querySelector("svg")).toBeNull();
  });
});

describe("MarkdownLink file links", () => {
  afterEach(() => {
    vi.useRealTimers();
    openInEditor.current = null;
  });

  function renderFileLink(): { link: HTMLElement; open: ReturnType<typeof vi.fn> } {
    const open = vi.fn();
    openInEditor.current = open;
    render(<MarkdownLink href="cadencr-file:src%2Flib%2Fa.ts?line=12">a.ts</MarkdownLink>);
    return { link: screen.getByRole("link", { name: "a.ts" }), open };
  }

  function longPress(link: HTMLElement): void {
    fireEvent.pointerDown(link, { pointerType: "touch", isPrimary: true });
    act(() => vi.advanceTimersByTime(500));
  }

  it("names its file for the transcript's right-click menu and hover tooltip", () => {
    const { link } = renderFileLink();
    expect(link).toHaveAttribute("data-file-path", "src/lib/a.ts");
    expect(link).toHaveAttribute("data-file-line", "12");
    expect(link).toHaveAttribute("title", "src/lib/a.ts:12");
  });

  it("does not open when the click ends a drag-selection of the file link text", () => {
    const { link, open } = renderFileLink();
    select(link);
    fireEvent.click(link);
    expect(open).not.toHaveBeenCalled();
  });

  it("opens the file on a short tap", () => {
    vi.useFakeTimers();
    const { link, open } = renderFileLink();

    fireEvent.pointerDown(link, { pointerType: "touch", isPrimary: true });
    fireEvent.pointerUp(link, { pointerType: "touch" });
    fireEvent.click(link);
    act(() => vi.advanceTimersByTime(500));

    expect(open).toHaveBeenCalledWith("src/lib/a.ts", 12, undefined);
    expect(screen.queryByText("Copy path")).toBeNull();
  });

  it("opens its menu with the full path on a long press, without opening the file", () => {
    vi.useFakeTimers();
    const { link, open } = renderFileLink();

    longPress(link);
    fireEvent.pointerUp(link, { pointerType: "touch" });
    fireEvent.click(link);

    expect(screen.getByText(/src\/lib\/a\.ts:12/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy path" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy path with line" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open file" })).toBeInTheDocument();
    expect(open).not.toHaveBeenCalled();
  });

  it("lets a later click open the file after a long press with no trailing click", () => {
    vi.useFakeTimers();
    const { link, open } = renderFileLink();

    longPress(link);
    fireEvent.pointerUp(link, { pointerType: "touch" });
    act(() => vi.advanceTimersByTime(1000));
    fireEvent.click(link);

    expect(open).toHaveBeenCalledTimes(1);
  });

  it("takes over Android's long-press context menu", () => {
    vi.useFakeTimers();
    const { link } = renderFileLink();

    fireEvent.pointerDown(link, { pointerType: "touch", isPrimary: true });
    // `false` = cancelled: no native link menu or text selection.
    expect(fireEvent.contextMenu(link)).toBe(false);

    expect(screen.getByRole("button", { name: "Copy path" })).toBeInTheDocument();
  });

  it("leaves a finger that moves away (a scroll) or a second finger without a menu", () => {
    vi.useFakeTimers();
    const { link } = renderFileLink();

    fireEvent.pointerDown(link, { pointerType: "touch", isPrimary: true, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(link, { pointerType: "touch", clientX: 0, clientY: 40 });
    act(() => vi.advanceTimersByTime(500));
    fireEvent.pointerDown(link, { pointerType: "touch", isPrimary: true });
    fireEvent.pointerDown(link, { pointerType: "touch", isPrimary: false });
    act(() => vi.advanceTimersByTime(500));

    expect(screen.queryByRole("button", { name: "Copy path" })).toBeNull();
  });

  it("keeps a mouse right-click for the surrounding menu", () => {
    const { link } = renderFileLink();
    fireEvent.pointerDown(link, { pointerType: "mouse", button: 2 });
    // `true` = not cancelled: the transcript's menu still receives it.
    expect(fireEvent.contextMenu(link)).toBe(true);
  });
});
