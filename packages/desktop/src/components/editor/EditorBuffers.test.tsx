import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useQuery } from "@tanstack/react-query";
import { getReadFileQueryKey, type ReadFileParams } from "@/api/generated";
import {
  act,
  createTestQueryClient,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@/test-utils";
import { useEditorStore } from "@/stores/editor-store";
import EditorPane from "./EditorPane";
import { registerCodeMirrorFocus } from "@/lib/editors/code-mirror-focus";
import { useWorkspaceEditHost } from "./lsp/useWorkspaceEditHost";
import { saveFile } from "./editorSaveRegistry";

const { choose, write, read, writeClosed } = vi.hoisted(() => ({
  choose: vi.fn(),
  write: vi.fn(),
  read: vi.fn(),
  writeClosed: vi.fn(),
}));
vi.mock("@/lib/desktop-bridge", async (original) => ({
  ...(await original<typeof import("@/lib/desktop-bridge")>()),
  desktopBridge: { showSaveDialog: choose },
}));
vi.mock("@/api/generated", async (original) => ({
  ...(await original<typeof import("@/api/generated")>()),
  useWriteFile: () => ({ mutateAsync: write, isPending: false }),
  useGetFeatureWorkingDir: () => ({ data: { path: "/project" } }),
  useReadFile: (params: ReadFileParams) =>
    useQuery({
      queryKey: getReadFileQueryKey(params),
      queryFn: read,
      staleTime: Infinity,
    }),
  readFile: read,
  writeFile: writeClosed,
  useGetBlame: () => ({}),
}));
vi.mock("@/hooks/useFileTreeMutations", () => ({ useFileTreeMutations: () => ({}) }));
vi.mock("@/hooks/useSetting", () => ({ useSetting: () => ({ value: "false" }) }));
vi.mock("@/hooks/useEditorLanguage", () => ({
  useEditorLanguage: () => ({ languageId: "plaintext" }),
}));
vi.mock("@/lib/lsp/useLsp", () => ({ useLsp: () => ({ extension: [], status: "unsupported" }) }));
vi.mock("@/lib/editor/git-gutter/useGitGutter", () => ({
  useGitGutter: () => ({ extension: [] }),
}));
vi.mock("./lsp/useLspSuggestion", () => ({ useLspSuggestion: vi.fn() }));
vi.mock("./lsp/EditorLspLayer", () => ({ EditorCommandsSlot: () => null }));
vi.mock("./useEditorFormat", () => ({ useEditorFormat: () => ({}) }));
vi.mock("./EditorLanguageSelector", () => ({ EditorLanguageSelector: () => null }));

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
  write.mockReset().mockResolvedValue({ revision: "saved" });
  read.mockReset().mockResolvedValue({ content: "on disk", revision: "original" });
  writeClosed.mockReset();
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
      data: {
        project_id: 7,
        feature_id: 1,
        file_path: "same.txt",
        content: "one",
        expected_revision: "original",
      },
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
    const gate = Promise.withResolvers<{ revision: string }>();
    write.mockReturnValueOnce(gate.promise);
    fireEvent.click(screen.getByLabelText("Close same.txt"));
    fireEvent.click(screen.getByText("Save & Close"));
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    replace(view, "typed later");
    act(() => {
      store().openUntitledBuffer(1, "main", 1);
    });
    await act(async () => {
      gate.resolve({ revision: "first" });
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
    const gate = Promise.withResolvers<{ revision: string }>();
    write.mockReturnValueOnce(gate.promise);
    await act(async () => {
      save();
    });
    expect(screen.getByText("Discard")).toBeDisabled();
    replace(view, "newer");
    await act(async () => {
      gate.resolve({ revision: "first" });
    });
    expect(pane().activeFilePath).toBe(filePath);
    choose.mockResolvedValueOnce("/project/new.txt");
    expect(activeView(container).state.doc.toString()).toBe("newer");
    await act(async () => {
      save();
    });
    expect(write).toHaveBeenLastCalledWith({
      data: expect.objectContaining({
        file_path: "new.txt",
        content: "newer",
        expected_revision: "missing",
      }),
    });
    expect(pane().tabs).toHaveLength(0);
  });

  it("preserves the original revision through refetch, inactive close and remount", async () => {
    store().openFile(1, "main", "same.txt");
    const queryClient = createTestQueryClient();
    const mounted = render(editor(), { queryClient });
    replace(await waitFor(() => activeView(mounted.container)), "mine");
    act(() => {
      store().openUntitledBuffer(1, "main");
    });
    read.mockResolvedValue({ content: "theirs", revision: "changed" });
    await act(async () => {
      await queryClient.refetchQueries();
    });
    await screen.findByText("Disk changed");
    mounted.unmount();
    const restored = render(editor());
    await screen.findByText("Disk changed");
    fireEvent.click(screen.getByLabelText("Close same.txt"));
    await act(async () => {
      fireEvent.click(screen.getByText("Save & Close"));
    });
    expect(write).not.toHaveBeenCalled();
    expect(pane().tabs[0].isDirty).toBe(true);
    fireEvent.click(screen.getByText("Cancel"));
    fireEvent.click(screen.getByText("same.txt"));
    expect(activeView(restored.container).state.doc.toString()).toBe("mine");
    fireEvent.click(screen.getByText("Disk changed"));
    read.mockResolvedValue({ content: "mine", revision: "saved" });
    await act(async () => {
      fireEvent.click(screen.getByText("Overwrite disk"));
    });
    expect(write).toHaveBeenCalledExactlyOnceWith({
      data: expect.objectContaining({ expected_revision: "changed", content: "mine" }),
    });
    expect(pane().tabs[0].isDirty).toBe(false);
  });

  it("keeps a deleted file's draft editable after losing the read cache", async () => {
    store().openFile(1, "main", "same.txt");
    const mounted = render(editor());
    replace(await waitFor(() => activeView(mounted.container)), "mine");
    mounted.unmount();
    read.mockRejectedValue(new Error("File not found"));
    const restored = render(editor());
    const view = await waitFor(() => activeView(restored.container));
    expect(view.state.doc.toString()).toBe("mine");
    replace(view, "still mine");
    restored.unmount();
    const next = render(editor());
    await waitFor(() => expect(activeView(next.container).state.doc.toString()).toBe("still mine"));
    write.mockRejectedValueOnce({
      isAxiosError: true,
      response: {
        status: 409,
        data: { code: "EDITOR_FILE_CONFLICT", details: { revision: "missing" } },
      },
    });
    fireEvent.click(screen.getByLabelText("Close same.txt"));
    await act(async () => {
      fireEvent.click(screen.getByText("Save & Close"));
    });
    expect(write).toHaveBeenCalledWith({
      data: expect.objectContaining({ expected_revision: "original", content: "still mine" }),
    });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Cancel"));
    expect(screen.getByText("Disk changed")).toBeInTheDocument();
    expect(pane().tabs[0].isDirty).toBe(true);
  });

  it("uses the creation revision for the first edit and close of a background Save As tab", async () => {
    const filePath = store().openUntitledBuffer(1, "main");
    const queryClient = createTestQueryClient();
    const mounted = render(editor(), { queryClient });
    replace(await waitFor(() => activeView(mounted.container)), "first");
    choose.mockResolvedValue("/project/a.txt");
    write.mockResolvedValueOnce({ revision: "created" });
    // The creation response must be sufficient while the follow-up read is pending.
    const refetch = Promise.withResolvers<{ content: string; revision: string }>();
    read.mockReturnValueOnce(refetch.promise);
    await act(async () => {
      await saveFile({ featureId: 1, paneId: "main", filePath });
    });
    const key = getReadFileQueryKey({ project_id: 7, feature_id: 1, file_path: "a.txt" });
    expect(queryClient.getQueryData(key)).toMatchObject({ content: "first", revision: "created" });
    replace(await waitFor(() => activeView(mounted.container)), "edited");
    act(() => {
      store().openUntitledBuffer(1, "main");
    });
    fireEvent.click(screen.getByLabelText("Close a.txt"));
    await act(async () => {
      fireEvent.click(screen.getByText("Save & Close"));
    });
    expect(write.mock.calls.map(([{ data }]) => data.expected_revision)).toEqual([
      "missing",
      "created",
    ]);
    expect(pane().tabs.map((t) => t.fileName)).toEqual(["Untitled-1"]);
    refetch.resolve({ content: "first", revision: "created" });
  });

  it("routes open LSP edits through the background registry and closed edits through the API", async () => {
    store().openFile(1, "main", "same.txt");
    const mounted = render(editor());
    replace(await waitFor(() => activeView(mounted.container)), "renamed");
    act(() => {
      store().openUntitledBuffer(1, "main");
    });
    const { result } = renderHook(() =>
      useWorkspaceEditHost({
        projectId: 7,
        featureId: 1,
        workspaceRoot: "/project",
      }),
    );
    await act(async () => {
      await result.current.saveOpenFile("file:///project/same.txt");
    });
    expect(write).toHaveBeenCalledExactlyOnceWith({
      data: expect.objectContaining({ content: "renamed", expected_revision: "original" }),
    });
    const path = "/project/closed.txt";
    const source = await result.current.readFileText(path);
    await result.current.writeFileText(path, "next", source.revision);
    expect(writeClosed).toHaveBeenCalledExactlyOnceWith({
      feature_id: 1,
      project_id: 7,
      file_path: path,
      content: "next",
      expected_revision: "original",
    });

    // LSP closed-file edits must stay confined inside `workspaceRoot`.
    await expect(result.current.readFileText("/outside/secret.txt")).rejects.toThrow(
      /outside workspace/i,
    );
    await expect(
      result.current.writeFileText("/outside/secret.txt", "evil", "original"),
    ).rejects.toThrow(/outside workspace/i);
  });
});
