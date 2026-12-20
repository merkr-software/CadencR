import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenDiffInEditorProvider } from "@/components/diff/OpenDiffInEditorContext";
import { LinkRoutingContext, type LinkRouting } from "@/components/links/LinkRoutingContext";
import { Markdown } from "@/components/Markdown";
import * as promptSyntax from "@/components/prompt-editor/prompt-syntax";
import { UserMessageBlock } from "@/components/UserMessageBlock";
import { rejectApiRequests } from "@/test/reject-api-requests";
import { act, createTestQueryClient, fireEvent, render, screen } from "@/test-utils";
import { MachineScope } from "@/lib/mesh/machine-scope";
import { createSessionEntry } from "@/stores/ws-session-types";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { AgentSessionProvider } from "@/components/agent-session/agent-session-context";

const CONVERSATION = "[@@qa-project / Fix flaky tests](cadencr-conversation:feature/42)";

beforeEach(rejectApiRequests);
afterEach(() => {
  window.getSelection()?.removeAllRanges();
  useWsSessionStore.setState({ sessions: {} });
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function renderMessage(content: string, open = vi.fn(), reveal = vi.fn()) {
  const activateConversation = vi.fn(async () => undefined);
  const routing: LinkRouting = { activate: vi.fn(), activateConversation, setHoverLink: vi.fn() };
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(["conversation-project", 42], null);
  const ui = (text: string) => (
    <LinkRoutingContext.Provider value={routing}>
      <OpenDiffInEditorProvider onOpenFileInEditor={open} onRevealFileInFileManager={reveal}>
        <UserMessageBlock content={text} />
      </OpenDiffInEditorProvider>
    </LinkRoutingContext.Provider>
  );
  return { ...render(ui(content), { queryClient }), ui, open, reveal, activateConversation };
}

const bubble = () => screen.getByTestId("user-message-bubble");
/** [what is shown, what a copy yields] of every reference. */
const references = () =>
  Array.from(bubble().querySelectorAll("[data-prompt-source]"), (element) => [
    element.textContent,
    element.getAttribute("data-prompt-source"),
  ]);

describe("references of a sent message", () => {
  it("draws files, conversations and the opening command as tokens", () => {
    renderMessage(`/ping read @src/a/index.ts, @src/b/index.ts and @src/lib/ like ${CONVERSATION}`);
    expect(references()).toEqual([
      ["ping", "/ping"],
      ["a/index.ts", "@src/a/index.ts"],
      ["b/index.ts", "@src/b/index.ts"],
      ["lib/", "@src/lib/"],
      ["Fix flaky tests", CONVERSATION],
    ]);
    expect(bubble().querySelectorAll(".prompt-reference")).toHaveLength(5);
  });

  it("opens the file and the conversation a token names, and nothing for a command", () => {
    const { open, activateConversation } = renderMessage(`/ping @src/a.ts:12 ${CONVERSATION}`);
    fireEvent.click(screen.getByText("ping"));
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("link", { name: "File src/a.ts:12" }));
    expect(open).toHaveBeenCalledExactlyOnceWith("src/a.ts", 12, undefined);
    fireEvent.click(screen.getByRole("link", { name: /Fix flaky tests/ }));
    expect(activateConversation).toHaveBeenCalledExactlyOnceWith(42);
  });

  it("shows a folder in the file manager: no editor opens one", () => {
    const { open, reveal } = renderMessage("see @src/lib/");
    fireEvent.click(screen.getByRole("link", { name: "Folder src/lib/" }));
    expect(reveal).toHaveBeenCalledExactlyOnceWith("src/lib/");
    expect(open).not.toHaveBeenCalled();
  });

  it("keeps what the menus around a file link read, and its long-press menu", () => {
    vi.useFakeTimers();
    const { open } = renderMessage("see @src/a.ts:12");
    const link = screen.getByRole("link", { name: "File src/a.ts:12" });
    expect(link).toHaveAttribute("data-file-path", "src/a.ts");
    expect(link).toHaveAttribute("data-file-line", "12");
    fireEvent.pointerDown(link, { pointerType: "touch", isPrimary: true });
    act(() => vi.advanceTimersByTime(500));
    expect(screen.getByRole("button", { name: "Copy path with line" })).toBeInTheDocument();
    expect(open).not.toHaveBeenCalled();
  });

  it("marks a conversation busy while it opens", async () => {
    let settle = (): void => undefined;
    const { activateConversation } = renderMessage(CONVERSATION);
    activateConversation.mockReturnValue(
      new Promise((resolve) => (settle = () => resolve(undefined))),
    );
    const link = screen.getByRole("link", { name: /Fix flaky tests/ });
    fireEvent.click(link);
    expect(link).toHaveAttribute("aria-busy", "true");
    await act(async () => settle());
    expect(link).toHaveAttribute("aria-busy", "false");
  });

  it("opens another machine's conversation there", () => {
    const queryClient = createTestQueryClient();
    render(
      <MachineScope nodeId="node-1" featureId={1}>
        <UserMessageBlock content={CONVERSATION} />
      </MachineScope>,
      { queryClient },
    );
    expect(screen.getByRole("link")).toHaveAttribute("data-machine-id", "node-1");
    expect(references()).toEqual([["Fix flaky tests", CONVERSATION]]);
  });

  it.each([
    ["markdown marks in a path", "fix @src/__tests__/a.ts now", "@src/__tests__/a.ts"],
    ["a line indented in a list", "- one\n  @src/a.ts", "@src/a.ts"],
    ["a quoted block", "> one\n> @src/a.ts", "@src/a.ts"],
    ["an entity and an escape before it", "a &amp; \\* b @src/a.ts", "@src/a.ts"],
    ["bold around it", "**see @src/a.ts**", "@src/a.ts"],
    ["raw HTML beside it", "<b>x</b> @src/a.ts", "@src/a.ts"],
    ["a web link before it", "https://x.dev/y @src/a.ts", "@src/a.ts"],
    ["a quoted path", 'open @"src/a b.ts" now', '@"src/a b.ts"'],
  ])("finds a reference despite %s", (_case, content, source) => {
    renderMessage(content);
    expect(references().map(([, copied]) => copied)).toEqual([source]);
  });

  it("tells a repeated mention from the same text in code", () => {
    renderMessage("`@src/a.ts` then @src/a.ts");
    expect(references()).toEqual([["a.ts", "@src/a.ts"]]);
    expect(bubble().querySelector("code")).toHaveTextContent("@src/a.ts");
  });

  it("leaves references written in code and links alone", () => {
    renderMessage("```\n@src/a.ts\n```\n\n[see @src/b.ts](https://x.dev)");
    expect(references()).toEqual([]);
  });

  it("keeps agent text as it was", () => {
    render(<Markdown content={`/ping @src/a.ts`} />);
    expect(document.querySelector(".prompt-reference")).toBeNull();
    expect(screen.getByText("@src/a.ts")).toHaveClass("underline");
  });

  it("does not let agent text forge a token", () => {
    render(<Markdown content="[x](cadencr-prompt-reference:source=%40a.ts&label=b)" />);
    expect(document.querySelector(".prompt-reference")).toBeNull();
  });

  it("shows the project of another project's conversation, and parses only for that", () => {
    const parse = vi.spyOn(promptSyntax, "parsePromptReferences");
    const ui = (content: string, projectName: string | undefined) => (
      <AgentSessionProvider
        value={{
          wsSessionId: null,
          featureId: 1,
          projectName,
          sendPrompt: vi.fn(),
          openModelPicker: vi.fn(),
        }}
      >
        <UserMessageBlock content={content} />
      </AgentSessionProvider>
    );
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(["conversation-project", 42], null);
    const { rerender } = render(ui(CONVERSATION, "qa-project"), { queryClient });
    expect(references()).toEqual([["Fix flaky tests", CONVERSATION]]);
    rerender(ui(CONVERSATION, "api"));
    expect(references()).toEqual([["qa-project / Fix flaky tests", CONVERSATION]]);
    rerender(ui("read @src/a.ts", "api"));
    const parsed = parse.mock.calls.length;
    rerender(ui("read @src/a.ts", "web"));
    expect(parse.mock.calls.length).toBe(parsed);
  });

  it("recognizes the session's commands once its list arrives", () => {
    const session = (slashCommands: ReturnType<typeof createSessionEntry>["slashCommands"]) =>
      useWsSessionStore.setState({
        sessions: {
          s1: {
            ...createSessionEntry(),
            slashCommands,
            promptCommandPolicy: {
              slashCommandPlacement: "prompt_start",
              skillReferenceTrigger: "dollar",
              userShell: false,
            },
          },
        },
      });
    session([]);
    render(
      <AgentSessionProvider
        value={{ wsSessionId: "s1", featureId: 1, sendPrompt: vi.fn(), openModelPicker: vi.fn() }}
      >
        <UserMessageBlock content="run $review then $HOME" />
      </AgentSessionProvider>,
    );
    expect(references()).toEqual([]);
    act(() => session([{ name: "review", description: "", kind: "skill" }]));
    expect(references()).toEqual([["review", "$review"]]);
  });
});

describe("shape of a sent message", () => {
  it("keeps each typed line and one blank line between blocks", () => {
    renderMessage("one\ntwo\n\nthree\n- four");
    const [first, blank, third, list] = Array.from(
      bubble().querySelector(".user-message-markdown > div")?.children ?? [],
    );
    expect(first.querySelectorAll("br")).toHaveLength(1);
    expect(blank.tagName).toBe("DIV");
    expect(blank).toBeEmptyDOMElement();
    expect(third).toHaveTextContent("three");
    expect(list.tagName).toBe("UL");
  });

  it("keeps the paragraph a lone reference fills", () => {
    renderMessage("@src/a.ts\n\n- @src/b.ts");
    expect(screen.getByText("a.ts").closest("p")).not.toBeNull();
    expect(screen.getByText("b.ts").closest("li")?.textContent).toBe("b.ts");
  });

  it("parses a message once however often its row renders", () => {
    const parse = vi.spyOn(promptSyntax, "parsePromptReferences");
    const { rerender, ui } = renderMessage("look at @src/a.ts");
    const parsed = parse.mock.calls.length;
    rerender(ui("look at @src/a.ts"));
    rerender(ui("look at @src/a.ts"));
    expect(parse.mock.calls.length).toBe(parsed);
  });
});

describe("copying a sent message", () => {
  function copy(start: Node, startOffset: number, end: Node, endOffset: number): DataTransfer {
    const range = document.createRange();
    range.setStart(start, startOffset);
    range.setEnd(end, endOffset);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    const clipboardData = new DataTransfer();
    fireEvent(
      document.body,
      Object.assign(new Event("copy", { bubbles: true, cancelable: true }), { clipboardData }),
    );
    return clipboardData;
  }
  const label = (text: string): Node => {
    const node = screen.getByText(text).firstChild;
    if (!node) throw new Error(`no text in ${text}`);
    return node;
  };

  it("yields the prompt for the whole bubble", () => {
    const content = `/ping read @src/a.ts like ${CONVERSATION} please\nsecond **line**\n\n- @src/lib/`;
    renderMessage(content);
    const all = bubble();
    expect(copy(all, 0, all, all.childNodes.length).getData("text/plain")).toBe(content);
  });

  it.each([
    "Read @src/a.ts:\n- one\n- two\n\nthen stop",
    "@src/a.ts\n\n## Plan\n- one\n\n- two\n\n### Next\n\n3. three\n4. four",
    "@src/a.ts\n> quoted\n>\n> twice\n\nend",
    "see @src/a.ts\n\n---\n\n- parent\n  - child @src/b.ts",
    "see @src/a.ts\n\n\n\nthen stop",
    "@src/a.ts\n- a\n\n  - b\n\n- c\n\n\nend",
    "@src/a.ts\n> - a\n>\n>   - b",
  ])("keeps the line breaks and blank lines of %j", (content) => {
    renderMessage(content);
    const all = bubble();
    expect(copy(all, 0, all, all.childNodes.length).getData("text/plain")).toBe(content);
  });

  it.each([
    "fix @src/a.ts\n```ts\nconst a = 1;\n\nlet b;\n```\nthen stop",
    "fix @src/a.ts\n\n```\nplain\n```\n- [ ] todo\n- [x] **done**",
    "fix @src/a.ts\n\n| a | b |\n| --- | --- |\n| 1 \\| 2 | `x` |\n\nthen stop",
  ])("keeps the code, boxes and tables of %j", (content) => {
    renderMessage(content);
    const all = bubble();
    expect(copy(all, 0, all, all.childNodes.length).getData("text/plain")).toBe(content);
  });

  it("yields the whole reference for a part of it", () => {
    renderMessage("read @src/a.ts now");
    expect(copy(label("a.ts"), 1, label("a.ts"), 3).getData("text/plain")).toBe("@src/a.ts");
    const paragraph = bubble().querySelector("p");
    if (!paragraph) throw new Error("no paragraph");
    const clipboard = copy(paragraph.childNodes[0], 2, label("a.ts"), 2);
    expect(clipboard.getData("text/plain")).toBe("ad @src/a.ts");
    expect(clipboard.getData("text/html")).toContain("ad @src/a.ts");
  });

  it("leaves out a reference the selection only touches", () => {
    renderMessage("read @src/a.ts now @src/b.ts");
    const paragraph = bubble().querySelector("p");
    if (!paragraph) throw new Error("no paragraph");
    expect(copy(label("a.ts"), 0, label("b.ts"), 0).getData("text/plain")).toBe("@src/a.ts now");
  });

  it("covers a selection that starts in another block", () => {
    const queryClient = createTestQueryClient();
    render(
      <>
        <p data-testid="reply">Done.</p>
        <UserMessageBlock content="now @src/a.ts" />
      </>,
      { queryClient },
    );
    const reply = screen.getByTestId("reply").firstChild;
    if (!reply) throw new Error("no reply");
    expect(copy(reply, 0, label("a.ts"), 4).getData("text/plain")).toBe("Done.\n\nnow @src/a.ts");
  });

  it("leaves any other selection to the browser", () => {
    renderMessage("no reference");
    const text = label("no reference");
    expect(copy(text, 0, text, 4).getData("text/plain")).toBe("");
  });
});
