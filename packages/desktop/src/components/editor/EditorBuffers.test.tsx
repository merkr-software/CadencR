import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@/test-utils";
import { useEditorStore } from "@/stores/editor-store";
import EditorPane from "./EditorPane";
import { registerCodeMirrorFocus } from "@/lib/editors/code-mirror-focus";
import { saveFile } from "./editorSaveRegistry";

const { choose, write } = vi.hoisted(() => ({ choose: vi.fn(), write: vi.fn() }));
vi.mock("@/lib/desktop-bridge", async (original) => ({
  ...(await original<typeof import("@/lib/desktop-bridge")>()),
  desktopBridge: { showSaveDialog: choose },
}));
vi.mock("@/api/generated", async (original) => ({
  ...(await original<typeof import("@/api/generated")>()),
  useWriteFile: () => ({ mutateAsync: write, isPending: false }),
  useGetFeatureWorkingDir: () => ({ data: { path: "/project" } }),
  useReadFile: () => ({ data: { content: "on disk" } }),
  useGetBlame: () => ({}),
}));
vi.mock("@/hooks/useFileTreeMutations", () => ({ useFileTreeMutations: () => ({}) }));
vi.mock("@/hooks/useSetting", () => ({ useSetting: () => ({ value: "false" }) }));
vi.mock("@/hooks/useEditorLanguage", () => ({
  useEditorLanguage: () => ({ languageId: "plaintext" }),
}));
vi.mock("@/lib/lsp/useLsp", () => ({ useLsp: () => ({ extension: [] }) }));
vi.mock("@/lib/editor/git-gutter/useGitGutter", () => ({
  useGitGutter: () => ({ extension: [] }),
}));
vi.mock("./lsp/useLspSuggestion", () => ({ useLspSuggestion: vi.fn() }));
vi.mock("./lsp/EditorLspLayer", () => ({ EditorCommandsSlot: () => null }));
vi.mock("./useEditorFormat", () => ({ useEditorFormat: () => ({}) }));
vi.mock("./EditorStatusBar", () => ({ EditorStatusBar: () => null }));

const store = useEditorStore.getState;
const pane = (id = 1) => store().features[id].panes.main;
const editor = (id = 1) => <EditorPane featureId={id} paneId="main" projectId={7} isActive />;
function activeView(root: HTMLElement) {
  const node = Array.from(root.querySelectorAll<HTMLElement>(".cm-editor")).find(
    (el) => !el.closest("[hidden]"),
  );
  if (!node) throw new Error("Missing active editor");
  return EditorView.findFromDOM(node)!;
}
function replace(view: EditorView, insert: string) {
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert } }));
}
beforeEach(() => {
  useEditorStore.setState({ features: {} });
  choose.mockReset();
  write.mockReset().mockResolvedValue(undefined);
});

describe("editor buffer lifetime", () => {
  it("keeps independent scratch documents across focus changes and a full remount", async () => {
    const a = store().openUntitledBuffer(1, "main");
    const mounted = render(editor());
    const first = await waitFor(() => activeView(mounted.container));
    replace(first, "alpha");
    act(() => {
      store().openUntitledBuffer(1, "main");
    });
    const second = await waitFor(() => activeView(mounted.container));
    replace(second, "beta");
    fireEvent.click(screen.getByText("Untitled-1"));
    expect(activeView(mounted.container).state.doc.toString()).toBe("alpha");
    mounted.unmount();
    const restored = render(editor());
    await waitFor(() => expect(activeView(restored.container).state.doc.toString()).toBe("alpha"));
    fireEvent.click(screen.getByText("Untitled-2"));
    expect(activeView(restored.container).state.doc.toString()).toBe("beta");
    expect(pane().tabs[0].filePath).toBe(a);
  });

  it("saves a background file from the correct conversation after remount", async () => {
    for (const id of [1, 2]) store().openFile(id, "main", "same.txt");
    const mounted = render(editor());
    replace(await waitFor(() => activeView(mounted.container)), "one");
    mounted.unmount();
    const restored = render(editor());
    await waitFor(() => expect(activeView(restored.container).state.doc.toString()).toBe("one"));
    act(() => {
      store().openUntitledBuffer(1, "main");
    });
    const other = render(editor(2));
    replace(await waitFor(() => activeView(other.container)), "two");
    await act(async () => {
      await saveFile({ featureId: 1, paneId: "main", filePath: "same.txt" });
    });
    expect(write).toHaveBeenCalledExactlyOnceWith({
      data: { project_id: 7, feature_id: 1, file_path: "same.txt", content: "one" },
    });
    expect(pane().tabs[0].isDirty).toBe(false);
    expect(pane(2).tabs[0].isDirty).toBe(true);
    expect(activeView(other.container).state.doc.toString()).toBe("two");
  });

  it("keeps edits after an in-flight save and refuses to close a newer revision", async () => {
    store().openFile(1, "main", "same.txt");
    const { container } = render(editor());
    const view = await waitFor(() => activeView(container));
    replace(view, "in flight");
    const gate = Promise.withResolvers<void>();
    write.mockReturnValueOnce(gate.promise);
    fireEvent.click(screen.getByLabelText("Close same.txt"));
    fireEvent.click(screen.getByText("Save & Close"));
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    replace(view, "typed later");
    act(() => {
      store().openUntitledBuffer(1, "main", 1);
    });
    await act(async () => {
      gate.resolve();
    });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(pane().tabs[0].isDirty).toBe(true);
    fireEvent.click(screen.getByText("Cancel"));
    fireEvent.click(screen.getByText("same.txt"));
    expect(activeView(container).state.doc.toString()).toBe("typed later");
  });

  it("restores typing focus after closing a background draft", async () => {
    store().openUntitledBuffer(1, "main");
    store().openUntitledBuffer(1, "main");
    const { container } = render(editor());
    const view = await waitFor(() => activeView(container));
    const unregister = registerCodeMirrorFocus(1, () => view.focus());
    try {
      fireEvent.click(screen.getByLabelText("Close Untitled-1"));
      await waitFor(() => expect(view.hasFocus).toBe(false));
      fireEvent.click(screen.getByText("Discard"));
      await waitFor(() => expect(view.hasFocus).toBe(true));
      expect(pane().tabs.map((tab) => tab.fileName)).toEqual(["Untitled-2"]);
    } finally {
      unregister();
    }
  });

  it("blocks Save As over a dirty destination and keeps both buffers", async () => {
    store().openFile(1, "main", "same.txt");
    const { container } = render(editor());
    replace(await waitFor(() => activeView(container)), "existing changes");
    act(() => {
      store().openUntitledBuffer(1, "main");
    });
    replace(await waitFor(() => activeView(container)), "new text");
    choose.mockResolvedValue("/project/same.txt");
    fireEvent.click(screen.getByLabelText("Close Untitled-1"));
    await act(async () => {
      fireEvent.click(screen.getByText("Save & Close"));
    });
    expect(write).not.toHaveBeenCalled();
    expect(pane().tabs).toHaveLength(2);
    expect(activeView(container).state.doc.toString()).toBe("new text");
    fireEvent.click(screen.getByText("Cancel"));
    fireEvent.click(screen.getByText("same.txt"));
    expect(activeView(container).state.doc.toString()).toBe("existing changes");
  });

  it("keeps the tab on cancel, failure and typing during Save As, then closes the saved identity", async () => {
    const filePath = store().openUntitledBuffer(1, "main");
    const { container } = render(editor());
    const view = await waitFor(() => activeView(container));
    replace(view, "first");
    fireEvent.click(screen.getByLabelText("Close Untitled-1"));
    const save = () => fireEvent.click(screen.getByText("Save & Close"));
    choose.mockResolvedValueOnce(null).mockResolvedValue("/project/a.txt");
    await act(async () => {
      save();
    });
    expect(write).not.toHaveBeenCalled();
    expect(pane().activeFilePath).toBe(filePath);
    write.mockRejectedValueOnce(new Error("Disk full"));
    await act(async () => {
      save();
    });
    expect(pane().activeFilePath).toBe(filePath);
    const gate = Promise.withResolvers<void>();
    write.mockReturnValueOnce(gate.promise);
    await act(async () => {
      save();
    });
    expect(screen.getByText("Discard")).toBeDisabled();
    replace(view, "newer");
    await act(async () => {
      gate.resolve();
    });
    expect(pane().activeFilePath).toBe(filePath);
    expect(activeView(container).state.doc.toString()).toBe("newer");
    await act(async () => {
      save();
    });
    expect(write).toHaveBeenLastCalledWith({
      data: expect.objectContaining({ file_path: "a.txt", content: "newer" }),
    });
    expect(pane().tabs).toHaveLength(0);
  });
});
