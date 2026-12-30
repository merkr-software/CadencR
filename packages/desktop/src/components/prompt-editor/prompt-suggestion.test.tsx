import { createRef } from "react";
import { UNDO_COMMAND, type LexicalEditor } from "lexical";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, createEvent, fireEvent, screen } from "@/test-utils";
import {
  PROJECT_MCP_ENABLED_SETTING_KEY,
  WORKSPACE_MCP_ENABLED_SETTING_KEY,
} from "@/lib/mcp-settings";
import { renderWithQueries, unsetSettings } from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";
import { PromptEditor, type PromptEditorHandle } from "./PromptEditor";

const render = renderWithQueries(
  unsetSettings(WORKSPACE_MCP_ENABLED_SETTING_KEY, PROJECT_MCP_ENABLED_SETTING_KEY),
);
beforeEach(rejectApiRequests);

const SUGGESTION = "run the tests\nand commit";

async function setup(props: React.ComponentProps<typeof PromptEditor> = {}) {
  const ref = createRef<PromptEditorHandle>();
  const onAccept = vi.fn(() => ref.current?.setText(SUGGESTION));
  render(
    <PromptEditor ref={ref} placeholder={SUGGESTION} onAcceptSuggestion={onAccept} {...props} />,
  );
  // The editor's first update lands in a microtask, before any key could.
  await act(async () => {});
  const box = screen.getByRole("textbox") as HTMLElement & { __lexicalEditor: LexicalEditor };
  return {
    onAccept,
    text: () => ref.current?.getText(),
    setText: (text: string) => act(async () => ref.current?.setText(text)),
    undo: () => act(async () => void box.__lexicalEditor.dispatchCommand(UNDO_COMMAND, undefined)),
    /** Whether the prompt took the key (otherwise the browser moves the focus). */
    press: async (init: KeyboardEventInit = {}) => {
      const event = createEvent.keyDown(box, { key: "Tab", code: "Tab", ...init });
      await act(async () => void fireEvent(box, event));
      return event.defaultPrevented;
    },
  };
}

describe("Tab in the prompt", () => {
  it("accepts the suggestion whole, unsent, and undo empties the prompt again", async () => {
    const onEnterSend = vi.fn(() => true);
    const { press, text, undo } = await setup({ onEnterSend });
    expect(await press()).toBe(true);
    expect(text()).toBe(SUGGESTION);
    expect(onEnterSend).not.toHaveBeenCalled();
    await undo();
    expect(text()).toBe("");
    expect(await press()).toBe(true);
    expect(text()).toBe(SUGGESTION);
  });

  it("moves the focus on once the prompt holds text", async () => {
    const { onAccept, press, setText, text } = await setup();
    await setText("my own words");
    expect(await press()).toBe(false);
    expect(text()).toBe("my own words");
    await setText(" ");
    expect(await press()).toBe(false);
    expect(onAccept).not.toHaveBeenCalled();
  });

  it.each([
    ["Shift+Tab", { shiftKey: true }],
    ["Ctrl+Tab", { ctrlKey: true }],
    ["a composition", { isComposing: true }],
  ])("leaves %s alone", async (_, init) => {
    const { onAccept, press } = await setup();
    expect(await press(init)).toBe(false);
    expect(onAccept).not.toHaveBeenCalled();
  });

  it("keeps moving the focus without a suggestion", async () => {
    const { press, text } = await setup({ onAcceptSuggestion: undefined });
    expect(await press()).toBe(false);
    expect(text()).toBe("");
  });

  it("completes the open slash menu, and stays inert in shell mode", async () => {
    const { onAccept, press, setText, text } = await setup({
      localReferences: false,
      promptCommandPolicy: {
        slashCommandPlacement: "anywhere",
        skillReferenceTrigger: "slash",
        userShell: true,
      },
      slashCommands: [{ name: "review", description: "Review", kind: "command" }],
    });
    await setText("/rev");
    expect((await screen.findAllByText("Review")).length).toBeGreaterThan(0);
    expect(await press()).toBe(true);
    expect(text()).toBe("/review ");
    await setText("!");
    expect(await press()).toBe(false);
    expect(onAccept).not.toHaveBeenCalled();
  });
});
