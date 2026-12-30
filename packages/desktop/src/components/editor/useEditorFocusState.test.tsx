import { act, renderHook } from "@testing-library/react";
import type { EditorView } from "@codemirror/view";
import { expect, it, vi } from "vitest";
import { pluginTabSummary } from "@/components/plugin-tabs/plugin-tab-fixtures";
import type { EditorTarget } from "@/lib/editors/editor-registry";

const navigation = vi.hoisted(() => ({
  focus: vi.fn().mockResolvedValue(undefined),
  isOpening: vi.fn(() => false),
}));
vi.mock("@/lib/editors/editor-runtime", () => ({ editorNavigation: navigation }));
import { focusTabAfterClose } from "@/components/view-tabs/focus-after-close";
import { useEditorFocusState } from "./useEditorFocusState";

it("cancels pending plugin focus when CodeMirror takes over under the same editor id", () => {
  const target: EditorTarget = {
    kind: "plugin",
    id: "plugin:example",
    plugin: pluginTabSummary({ id: "example" }),
  };
  const initialProps: { selected: EditorTarget } = { selected: target };
  const { result, rerender, unmount } = renderHook(
    ({ selected }: { selected: EditorTarget }) => useEditorFocusState(7, "main", true, selected),
    { initialProps },
  );
  act(() => result.current.focusActiveEditor());
  const current = navigation.focus.mock.calls[0]?.[2] as () => boolean;
  expect(current()).toBe(true);
  rerender({
    selected: { kind: "codemirror", id: target.id, reason: "The plugin did not answer." },
  });
  expect(current()).toBe(false);
  unmount();
  expect(current()).toBe(false);
});

it("hands the focus to the code of a picked file, not of the one a closed tab leaves", () => {
  const target: EditorTarget = { kind: "codemirror", id: "codemirror" };
  const { result, unmount } = renderHook(() => useEditorFocusState(7, "main", true, target));
  const row = document.createElement("div");
  row.innerHTML = `<div data-editor-file-tab><button></button></div>
    <div data-editor-file-tab><button></button></div>`;
  document.body.append(row);
  const [first, second] = row.querySelectorAll("button");
  const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => {
    run(0);
    return 0;
  });
  const show = (): ReturnType<typeof vi.fn> => {
    const focus = vi.fn();
    act(() => result.current.handleEditorViewChange("main", { focus } as unknown as EditorView));
    return focus;
  };
  try {
    focusTabAfterClose(first!);
    expect(show()).not.toHaveBeenCalled();
    second!.focus();
    expect(show()).toHaveBeenCalledOnce();
    // Picked where the close left it.
    focusTabAfterClose(first!);
    first!.click();
    expect(show()).toHaveBeenCalledOnce();
    second!.focus();
    // Back on the first one by hand: it is a tab like any other.
    first!.focus();
    expect(show()).toHaveBeenCalledOnce();
  } finally {
    frame.mockRestore();
    row.remove();
    unmount();
  }
});
