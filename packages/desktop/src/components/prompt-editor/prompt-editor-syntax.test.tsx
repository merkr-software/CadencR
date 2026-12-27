import { createRef } from "react";
import { QueryClient } from "@tanstack/react-query";
import {
  $createParagraphNode,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  $isTextNode,
  CONTROLLED_TEXT_INSERTION_COMMAND,
  DELETE_CHARACTER_COMMAND,
  DRAGSTART_COMMAND,
  HISTORY_PUSH_TAG,
  INSERT_LINE_BREAK_COMMAND,
  KEY_ARROW_UP_COMMAND,
  PASTE_TAG,
  UNDO_COMMAND,
  type LexicalEditor,
} from "lexical";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getGetFeatureQueryKey,
  getGetProjectSettingsQueryKey,
  type Feature,
} from "@/api/generated";
import { act, fireEvent, screen } from "@/test-utils";
import {
  PROJECT_MCP_ENABLED_SETTING_KEY,
  WORKSPACE_MCP_ENABLED_SETTING_KEY,
} from "@/lib/mcp-settings";
import type { SlashCommand } from "@/lib/slash-command";
import { renderWithQueries, unsetSettings } from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";
import { $isPromptLineNode } from "./nodes/PromptLineNode";
import { rememberPickedFile } from "./picked-files";
import { $offsetOfPoint } from "./prompt-line-content";
import { PromptEditor, type PromptEditorHandle } from "./PromptEditor";

const render = renderWithQueries(
  unsetSettings(WORKSPACE_MCP_ENABLED_SETTING_KEY, PROJECT_MCP_ENABLED_SETTING_KEY),
);
beforeEach(rejectApiRequests);

const COMMANDS: SlashCommand[] = [{ name: "review", description: "Review", kind: "command" }];
const POLICY = {
  slashCommandPlacement: "anywhere",
  skillReferenceTrigger: "slash",
  userShell: true,
} as const;

function clientWithReferencedProject(): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  client.setQueryData(getGetFeatureQueryKey(42), { id: 42, project_id: 3 } as Feature);
  client.setQueryData(getGetProjectSettingsQueryKey(3), [{ key: "color", value: "e11d48" }]);
  return client;
}

type Props = React.ComponentProps<typeof PromptEditor>;

function setup(props: Props = {}) {
  const ref = createRef<PromptEditorHandle>();
  // Stable, as the composer's own props are.
  const all: Props = { slashCommands: COMMANDS, promptCommandPolicy: POLICY, ...props };
  const element = (next: Props) => <PromptEditor ref={ref} localReferences={false} {...next} />;
  const view = render(element(all), { queryClient: clientWithReferencedProject() });
  const box = screen.getByRole("textbox") as HTMLElement & { __lexicalEditor: LexicalEditor };
  const editor = box.__lexicalEditor;
  const update = async (change: () => void, tag: string = HISTORY_PUSH_TAG): Promise<void> => {
    await act(async () => editor.update(change, { discrete: true, tag }));
  };
  return {
    box,
    editor,
    update,
    rerender: (next: Props) => act(async () => view.rerender(element({ ...all, ...next }))),
    text: () => ref.current?.getText(),
    setText: (text: string) => act(async () => ref.current?.setText(text)),
    insertText: (text: string) => act(async () => ref.current?.insertText(text)),
    insert: (text: string, tag?: string) => update(() => $getSelection()?.insertText(text), tag),
    /** One update per character, like the keyboard. */
    type: async (text: string) => {
      for (const character of text) await update(() => $getSelection()?.insertText(character));
    },
    dispatch: (command: Parameters<LexicalEditor["dispatchCommand"]>[0], payload: unknown) =>
      act(async () => void editor.dispatchCommand(command, payload)),
    caret: () =>
      editor.getEditorState().read(() => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection)) return null;
        const { anchor } = selection;
        return [anchor.getNode().getTextContent(), anchor.offset, selection.isCollapsed()];
      }),
  };
}

const labels = (box: HTMLElement): (string | null)[] =>
  [...box.querySelectorAll("[data-prompt-reference]")].map((token) => token.textContent);
const styled = (box: HTMLElement): string[] =>
  [...box.querySelectorAll("[class*='md-']")].map((run) => `${run.className}:${run.textContent}`);
const lineKinds = (box: HTMLElement): (string | undefined)[] =>
  [...box.querySelectorAll<HTMLElement>(".prompt-line")].map((line) => line.dataset.line);

describe("the draft's text", () => {
  it.each([
    "Fix @src/a/index.ts:12 and @src/b/index.ts#L4-L9 so that `x` is **bold**",
    "/review [@@Cadencr / Work](cadencr-conversation:feature/42) please",
    "\n\n  - [ ] indented\t\n10. ten  \n\n",
    "```ts\nconst a = `@src/a.ts`;\n\n```\n> quote **x\n# T",
    "!ls **/*.ts @src/a.ts\n# not a heading",
    "!",
    "** ** * _ ~~ [] () [x]( @ @@ / $ \\",
  ])("comes back as it was written: %j", async (text) => {
    const { box, setText, text: read } = setup({ initialText: text });
    expect(read()).toBe(text);
    await setText("");
    await setText(text);
    expect(read()).toBe(text);
    expect(box.querySelectorAll(".prompt-line")).toHaveLength(text.split("\n").length);
  });
});

describe("reference tokens", () => {
  it("restores every kind from the draft, each showing a short label", () => {
    const { box } = setup({
      initialText:
        "/review @src/deep/a.ts and @src/ui/ for [@@Cadencr / Work](cadencr-conversation:feature/42)",
    });
    expect(labels(box)).toEqual(["review", "a.ts", "ui/", "Work"]);
  });

  it("tells two files of the same name apart for as long as both are there", async () => {
    const { box, dispatch, setText } = setup();
    await setText("@src/a/index.ts @src/b/index.ts");
    expect(labels(box)).toEqual(["a/index.ts", "b/index.ts"]);
    await dispatch(DELETE_CHARACTER_COMMAND, true);
    expect(labels(box)).toEqual(["index.ts"]);
    await dispatch(UNDO_COMMAND, undefined);
    expect(labels(box)).toEqual(["a/index.ts", "b/index.ts"]);
  });

  it("makes a typed reference a token only at the space after it", async () => {
    const { box, setText, text, type } = setup();
    await setText("");
    await type("see @src/a.ts");
    expect(labels(box)).toEqual([]);
    await type(" ");
    expect(labels(box)).toEqual(["a.ts"]);
    await type("now");
    expect(text()).toBe("see @src/a.ts now");
  });

  it("makes pasted and inserted references tokens at once", async () => {
    const { box, insert, insertText, setText } = setup();
    await setText("");
    await insert("@src/a.ts", PASTE_TAG);
    expect(labels(box)).toEqual(["a.ts"]);
    await insertText(" @src/b.ts");
    expect(labels(box)).toEqual(["a.ts", "b.ts"]);
  });

  it("makes dropped references tokens at once, as Lexical tags a paste but not a drop", async () => {
    const { box, dispatch, setText, text } = setup();
    await setText("see ");
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("text/plain", "@src/a.ts");
    const drop = new InputEvent("beforeinput", { inputType: "insertFromDrop" });
    await dispatch(CONTROLLED_TEXT_INSERTION_COMMAND, Object.assign(drop, { dataTransfer }));
    expect(labels(box)).toEqual(["a.ts"]);
    expect(text()).toBe("see @src/a.ts");
  });

  it("drags what a token sends, not the short name it shows", async () => {
    const { dispatch, update } = setup({ initialText: "see @src/deep/a.ts now" });
    await update(() => $getRoot().select(0, $getRoot().getChildrenSize()));
    const dataTransfer = new DataTransfer();
    await dispatch(DRAGSTART_COMMAND, Object.assign(new Event("dragstart"), { dataTransfer }));
    expect(dataTransfer.getData("text/plain")).toBe("see @src/deep/a.ts now");
  });

  it("deletes a token whole", async () => {
    const { dispatch, setText, text } = setup();
    await setText("see @src/a.ts");
    await dispatch(DELETE_CHARACTER_COMMAND, true);
    expect(text()).toBe("see ");
    await dispatch(UNDO_COMMAND, undefined);
    expect(text()).toBe("see @src/a.ts");
  });

  it("copies what a token sends, and marks it while it is selected", async () => {
    const { box, editor, setText, update } = setup();
    await setText("see @src/a.ts now");
    await update(() => void $getRoot().select(0, $getRoot().getChildrenSize()));
    expect(editor.read(() => $getSelection()?.getTextContent())).toBe("see @src/a.ts now");
    expect(box.querySelectorAll("[data-selected]")).toHaveLength(1);
    await update(() => void $getRoot().selectEnd());
    expect(box.querySelectorAll("[data-selected]")).toHaveLength(0);
  });

  it("focuses the prompt as the press lands, or a phone opens no keyboard", async () => {
    const { box, setText } = setup();
    await setText("see @src/a.ts now");
    box.blur();
    expect(document.activeElement).not.toBe(box);
    fireEvent.mouseDown(box.querySelector("[data-prompt-reference]") ?? box);
    expect(document.activeElement).toBe(box);
  });

  it("is selected by a click, and left on the side of the next one", async () => {
    const { box, editor, setText } = setup();
    await setText("@src/a.ts now");
    const token = box.querySelector("[data-prompt-reference]") ?? box;
    vi.spyOn(token, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 0, 40, 20));
    const click = async (clientX: number, detail = 1) => {
      await act(async () => {
        fireEvent.mouseDown(token, { clientX, detail });
        fireEvent.click(token, { clientX, detail });
      });
      return editor.read(() => {
        const selection = $getSelection();
        const line = $getRoot().getFirstChild();
        if (!$isRangeSelection(selection) || !$isPromptLineNode(line)) return null;
        // In the line, where a reference counts for one.
        return [selection.anchor, selection.focus].map((point) => $offsetOfPoint(line, point));
      });
    };
    expect(await click(15)).toEqual([0, 1]);
    expect(await click(15, 2)).toEqual([0, 1]);
    expect(await click(15)).toEqual([0, 0]);
    expect(await click(45)).toEqual([0, 1]);
    expect(await click(45)).toEqual([1, 1]);
  });

  it("names only commands the agent has", () => {
    const { box } = setup({ initialText: "/review or /nope" });
    expect(labels(box)).toEqual(["review"]);
  });

  it("draws a restored command when the catalog arrives, as if nothing happened", async () => {
    const onChange = vi.fn();
    const { box, caret, dispatch, rerender, text, type, update } = setup({
      initialText: "/review this",
      slashCommands: undefined,
      onChange,
    });
    await update(() => void $getRoot().selectEnd());
    await type("!");
    onChange.mockClear();
    expect(labels(box)).toEqual([]);
    const before = caret();
    await rerender({ slashCommands: COMMANDS });
    expect(labels(box)).toEqual(["review"]);
    expect(onChange).not.toHaveBeenCalled();
    expect(before).toEqual(["/review this!", 13, true]);
    expect(caret()).toEqual([" this!", 6, true]);
    await dispatch(UNDO_COMMAND, undefined);
    expect(text()).toBe("/review this");
  });

  it("draws a recalled prompt with the commands known by then", async () => {
    const { box, dispatch, rerender } = setup({
      slashCommands: undefined,
      onArrowUp: () => "/review",
      isBrowsingHistory: () => true,
    });
    await rerender({ slashCommands: COMMANDS });
    await dispatch(KEY_ARROW_UP_COMMAND, new KeyboardEvent("keydown", { key: "ArrowUp" }));
    expect(labels(box)).toEqual(["review"]);
  });

  it("makes none in a shell command, in code or in a fence", async () => {
    const { box, setText } = setup({ initialText: "!cat @src/a.ts" });
    expect(labels(box)).toEqual([]);
    await setText("`@src/a.ts`\n```\n@src/a.ts\n```");
    expect(labels(box)).toEqual([]);
  });

  it("keeps a picked file that text alone cannot tell from prose", async () => {
    rememberPickedFile({ kind: "file", path: "scripts/run", isDir: false });
    const { box, insert, setText, text } = setup();
    await setText("");
    await insert("@scripts/run now", PASTE_TAG);
    expect(labels(box)).toEqual(["run"]);
    expect(text()).toBe("@scripts/run now");
  });
});

describe("a token beside marks typed later", () => {
  it.each([
    ["quotes around it", "<@src/a.ts> and b.ts", 1, '@"'],
    ["an @ glued before it", "[@@P / T](cadencr-conversation:feature/42)/b.ts", 0, "@"],
  ])("survives %s", async (_name, draft, at, before) => {
    const { box, text, update, type } = setup({ initialText: draft });
    const tokens = labels(box);
    await update(() => {
      const line = $getRoot().getFirstChildOrThrow();
      if ($isPromptLineNode(line)) line.select(at === 0 ? 0 : 1, at === 0 ? 0 : 1);
      $getSelection()?.insertText(before);
      $getRoot().selectEnd();
    });
    await type(before === "@" ? " x" : '" x');
    expect(text()).not.toContain("\uFFFC");
    expect(text()).toContain(draft.match(/@src\/a\.ts|\[@@.*?\)/)?.[0]);
    expect(labels(box)).toEqual(tokens);
  });
});

describe("text an input method is composing", () => {
  function composing(editor: LexicalEditor) {
    const spy = vi.spyOn(editor, "isComposing").mockReturnValue(true);
    return () => spy.mockReturnValue(false);
  }

  it("is drawn once it is written, not while it is", async () => {
    const { box, editor, insert, update, text } = setup({ initialText: "x" });
    await update(() => $getRoot().clear().append($createParagraphNode()).selectEnd());
    const finish = composing(editor);
    await insert("- **あ**");
    expect(styled(box)).toEqual([]);
    finish();
    await insert(" ");
    expect(styled(box)).toContain("md-strong:あ");
    expect(text()).toBe("- **あ** ");
  });

  it("is drawn when the composition is cancelled", async () => {
    const { box, editor, insert, update } = setup({ initialText: "x" });
    await update(() => $getRoot().clear().append($createParagraphNode()).selectEnd());
    const finish = composing(editor);
    await insert("**あ**");
    finish();
    // What the input method's end does: a selection and no change of text.
    await update(() => $getRoot().selectStart());
    expect(styled(box)).toContain("md-strong:あ");
  });

  it("is left alone when the commands arrive meanwhile", async () => {
    const { box, editor, insert, update, rerender } = setup({ slashCommands: [] });
    await update(() => $getRoot().selectEnd());
    const finish = composing(editor);
    await insert("/review に");
    const line = box.querySelector(".prompt-line")?.firstChild;
    await rerender({ slashCommands: COMMANDS });
    expect(labels(box)).toEqual([]);
    expect(box.querySelector(".prompt-line")?.firstChild).toBe(line);
    finish();
    await insert(" ");
    expect(labels(box)).toEqual(["review"]);
  });
});

describe("live markdown", () => {
  it("draws marks and what they hold, and forgets them when a mark goes", async () => {
    const { box, setText, text, update } = setup();
    await setText("a **b**");
    expect(styled(box)).toEqual(["md-mark:**", "md-strong:b", "md-mark:**"]);
    await update(() => {
      const mark = $getRoot().getLastDescendant();
      if ($isTextNode(mark)) mark.spliceText(1, 1, "", true);
    });
    expect(text()).toBe("a **b*");
    expect(styled(box)).toEqual([]);
  });

  it("keeps the caret where it was when a mark closes", async () => {
    const { caret, setText, text, type } = setup();
    await setText("");
    await type("**b** c");
    expect(text()).toBe("**b** c");
    expect(caret()).toEqual([" c", 2, true]);
  });

  it("undoes a run of typing as one step, as before any format", async () => {
    const { dispatch, editor, setText, text } = setup();
    // No tag: the history decides by itself what belongs together, as it does for a person.
    const typeUntagged = async (typed: string): Promise<void> => {
      for (const character of typed) {
        await act(async () =>
          editor.update(() => $getSelection()?.insertText(character), { discrete: true }),
        );
      }
    };
    await setText("see **bold** ");
    await typeUntagged("and more words");
    expect(text()).toBe("see **bold** and more words");
    await dispatch(UNDO_COMMAND, undefined);
    expect(text()).toBe("see **bold** ");
  });

  it("undoes a format with the key that made it", async () => {
    const { box, dispatch, setText, text, type } = setup();
    await setText("**b*");
    await type("*");
    expect(styled(box)).toHaveLength(3);
    await dispatch(UNDO_COMMAND, undefined);
    expect(text()).toBe("**b*");
    expect(styled(box)).toEqual([]);
  });

  it("redraws the lines below when a fence opens or closes", async () => {
    const { box, setText, update } = setup();
    await setText("```\na **b**\n```\nc **d**");
    expect(lineKinds(box)).toEqual(["fence-open", "fence", "fence-close", undefined]);
    const writeMark = (mark: string) =>
      update(() => {
        const line = $getRoot().getChildAtIndex(2);
        const node = $isElementNode(line) ? line.getFirstChild() : null;
        if ($isTextNode(node)) node.setTextContent(mark);
      });
    await writeMark("``");
    expect(lineKinds(box)).toEqual(["fence-open", "fence", "fence", "fence"]);
    await writeMark("```");
    expect(lineKinds(box)).toEqual(["fence-open", "fence", "fence-close", undefined]);
  });

  it("leaves the DOM of a line alone while its looks do not change", async () => {
    const { box, insert, setText } = setup();
    await setText("one **two**\nthree");
    const [first, second] = box.querySelectorAll(".prompt-line");
    const before = [...first.childNodes];
    const written = second.firstChild;
    await insert("!");
    expect([...first.childNodes]).toEqual(before);
    expect(second.firstChild).toBe(written);
    expect(second.textContent).toBe("three!");
  });

  it("turns spellcheck off in code and tokens only", async () => {
    const { box, setText } = setup();
    await setText("a `b` **c**");
    // The property: happy-dom does not reflect it to the attribute.
    expect(box.querySelector<HTMLElement>(".md-code:not(.md-mark)")?.spellcheck).toBe(false);
    expect(box.querySelector<HTMLElement>(".md-strong")?.spellcheck).not.toBe(false);
    await setText("see @src/a.ts");
    expect(box.querySelector<HTMLElement>("[data-prompt-reference]")?.spellcheck).toBe(false);
  });

  it("draws no markdown in a shell command", async () => {
    const { box, setText } = setup();
    await setText("!echo **x**\n- y");
    expect(styled(box)).toEqual([]);
    expect(lineKinds(box)).toEqual([undefined, undefined]);
  });

  it("makes one paragraph per pasted line", async () => {
    const { box, setText, text, update } = setup();
    await setText("a");
    await update(() => {
      const selection = $getSelection();
      if ($isRangeSelection(selection)) selection.insertRawText("b\n\n- c");
    }, PASTE_TAG);
    expect(text()).toBe("ab\n\n- c");
    expect(lineKinds(box)).toEqual([undefined, undefined, "list"]);
  });
});

describe("a new line in a list", () => {
  it("continues the list, then ends it at an empty item", async () => {
    const { dispatch, setText, text, type } = setup();
    await setText("9. [x] a");
    await dispatch(INSERT_LINE_BREAK_COMMAND, false);
    expect(text()).toBe("9. [x] a\n10. [ ] ");
    await type("b");
    await dispatch(INSERT_LINE_BREAK_COMMAND, false);
    await dispatch(INSERT_LINE_BREAK_COMMAND, false);
    expect(text()).toBe("9. [x] a\n10. [ ] b\n");
  });

  it.each([
    ["- one", "- ", "two", "- one\n- two"],
    ["- one", "* ", "two", "- one\n* two"],
    ["1. one", "2. ", "two", "1. one\n2. two"],
    ["1. one", "5. ", "two", "1. one\n5. two"],
    ["- [x] one", "- ", "two", "- [x] one\n- [ ] two"],
    ["- [x] one", "- [ ] ", "two", "- [x] one\n- [ ] two"],
    ["- one", "- - ", "two", "- one\n- - two"],
    ["- one", "1. ", "two", "- one\n- 1. two"],
  ])("after %j, typing %j keeps one marker", async (draft, marker, rest, expected) => {
    const { dispatch, setText, text, type } = setup();
    await setText(draft);
    await dispatch(INSERT_LINE_BREAK_COMMAND, false);
    await type(marker + rest);
    expect(text()).toBe(expected);
  });

  it("puts the caret after the marker, and undoes the merge with the key that made it", async () => {
    const { box, caret, dispatch, setText, text, type } = setup();
    await setText("- one");
    await dispatch(INSERT_LINE_BREAK_COMMAND, false);
    await type("- ");
    expect(text()).toBe("- one\n- ");
    expect(caret()).toEqual(["- ", 2, true]);
    expect(lineKinds(box)).toEqual(["list", "list"]);
    await dispatch(UNDO_COMMAND, undefined);
    expect(text()).toBe("- one\n- -");
  });

  it("merges no marker that was not typed after its own", async () => {
    const { dispatch, insert, setText, text, type } = setup();
    await setText("- one");
    await dispatch(INSERT_LINE_BREAK_COMMAND, false);
    await insert("- ", PASTE_TAG);
    await type("a");
    expect(text()).toBe("- one\n- - a");
    await setText("- one\n- - ");
    await type("a");
    expect(text()).toBe("- one\n- - a");
    await setText("");
    await type("- - a");
    expect(text()).toBe("- - a");
  });

  it("is plain in prose, in code and in a shell command", async () => {
    const { dispatch, setText, text } = setup();
    for (const draft of ["prose", "```\n- a", "!- a"]) {
      await setText(draft);
      await dispatch(INSERT_LINE_BREAK_COMMAND, false);
      expect(text()).toBe(`${draft}\n`);
    }
  });
});
