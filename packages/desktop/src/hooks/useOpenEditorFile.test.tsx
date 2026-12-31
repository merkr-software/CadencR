import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditorTarget } from "@/lib/editors/editor-registry";
import { getGetWorkspaceSettingQueryKey } from "@/api/generated";
import { pluginTabSummary } from "@/components/plugin-tabs/plugin-tab-fixtures";
import { editorSurfaces } from "@/lib/editors/editor-surfaces";
import {
  builtinFallbacks,
  setReplacedTabs,
  useBuiltinTabFallbacks,
} from "@/lib/plugin-tabs/builtin-fallback";
import { useEditorNavigationStore } from "@/lib/editors/editor-navigation-store";
import { useEditorStore } from "@/stores/editor-store";
import {
  activateFeatureTab,
  getFocusedTab,
  isTabVisible,
  selectFeatureLayout,
  useFeatureLayoutStore,
} from "@/stores/feature-layout-store";
import { registerTabMountListener } from "@/stores/tab-host-registry";
import { createTestQueryClient } from "@/test-utils";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  loading: vi.fn(() => "pending"),
  dismiss: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  maxTabs: "10",
  nativeOpen: vi.fn(),
  nativeFocus: vi.fn(),
}));
vi.mock("@/lib/editors/editor-query", () => ({ readEditorTarget: mocks.read }));
vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/useSetting", () => ({
  useSetting: () => ({ value: mocks.maxTabs }),
}));
vi.mock("@/components/editor/neovim/editor-adapter", () => ({
  builtinNeovimEditor: { open: mocks.nativeOpen, focus: mocks.nativeFocus },
}));
vi.mock("@/lib/toast", () => ({
  toast: {
    loading: mocks.loading,
    dismiss: mocks.dismiss,
    error: mocks.error,
    info: mocks.info,
  },
}));
import { useEditorFileNavigator, useOpenEditorFile } from "./useOpenEditorFile";
const releases: (() => void)[] = [];
const plugin = pluginTabSummary({
  id: "example",
  editor: { label: "Editor", open_method: "files.open" },
});
const external: EditorTarget = { kind: "plugin", id: "plugin:example", plugin };
function setup(target: EditorTarget = external) {
  mocks.read.mockResolvedValue(target);
  const client = createTestQueryClient();
  client.setQueryData(getGetWorkspaceSettingQueryKey("editor_backend"), { value: target.id });
  const hook = renderHook(() => useOpenEditorFile(7), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  return { ...hook, client };
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.maxTabs = "10";
  useEditorStore.setState({ features: {} });
  useFeatureLayoutStore.setState({ features: {} });
  useBuiltinTabFallbacks.setState({ replaced: {}, shown: {} });
  useEditorNavigationStore.setState({
    engaged: {},
    opened: {},
    fallbacks: {},
    builtinOverrides: {},
  });
});
afterEach(() => {
  for (const release of releases.splice(0)) release();
});
describe("shared file opener", () => {
  it.each(["navigator", "opener"])(
    "reveals the selected editor when a custom tab replaces it through the %s",
    async (entry) => {
      const client = createTestQueryClient();
      mocks.read.mockResolvedValue({ kind: "codemirror", id: "codemirror" });
      setReplacedTabs(7, { editor: "replacement" }, { editor: "replacement" });
      const { result } = renderHook(
        () => {
          const navigate = useEditorFileNavigator();
          const open = useOpenEditorFile(7);
          return { navigate, open };
        },
        {
          wrapper: ({ children }) => (
            <QueryClientProvider client={client}>{children}</QueryClientProvider>
          ),
        },
      );
      act(() => {
        if (entry === "navigator") result.current.navigate(7, { path: "main.ts" });
        else result.current.open("main.ts");
      });
      await waitFor(() => expect(builtinFallbacks(7)).toEqual({ editor: "replacement" }));
      expect(useEditorStore.getState().features[7].panes.main.tabs[0].filePath).toBe("main.ts");
    },
  );
  it("shows a catalog error on the first opening before editor settings are cached", async () => {
    const { result, client } = setup();
    client.removeQueries({ queryKey: getGetWorkspaceSettingQueryKey("editor_backend") });
    mocks.read.mockImplementationOnce(
      async (
        _client: unknown,
        _featureId: number,
        _environment: unknown,
        selected: (id: string) => void,
      ) => {
        client.setQueryData(getGetWorkspaceSettingQueryKey("editor_backend"), {
          value: external.id,
        });
        selected(external.id);
        throw new Error("Catalog unavailable");
      },
    );
    act(() => result.current("first.ts", 2, 3));
    await waitFor(() =>
      expect(useEditorNavigationStore.getState().fallbacks[7]?.reason).toContain(
        "Catalog unavailable",
      ),
    );
    expect(useEditorStore.getState().features[7].panes.main.tabs[0].filePath).toBe("first.ts");
  });
  it("shows a fallback when the selected plugin catalog cannot be fetched", async () => {
    const { result } = setup();
    mocks.read.mockRejectedValueOnce(new Error("Catalog unavailable"));
    act(() => result.current("main.ts", 2, 3));
    await waitFor(() =>
      expect(useEditorNavigationStore.getState().fallbacks[7]?.reason).toContain(
        "Catalog unavailable",
      ),
    );
    expect(useEditorStore.getState().features[7].panes.main.tabs[0]).toMatchObject({
      filePath: "main.ts",
      pendingGoToColumn: 3,
    });
    expect(mocks.error).toHaveBeenCalled();
  });
  it("records and focuses a plugin file only after the backend acknowledges it", async () => {
    let acknowledge!: (value: { result: null }) => void;
    const backend = vi.fn(
      () =>
        new Promise<{ result: null }>((resolve) => {
          acknowledge = resolve;
        }),
    );
    const focus = vi.fn();
    releases.push(editorSurfaces.register("7:editor:example", { requestBackend: backend, focus }));
    const { result } = setup();
    act(() => result.current("src/main.ts", 42, 7));
    await waitFor(() =>
      expect(backend).toHaveBeenCalledWith("files.open", {
        path: "src/main.ts",
        line: 42,
        column: 7,
      }),
    );
    expect(focus).not.toHaveBeenCalled();
    expect(useEditorStore.getState().features[7]).toBeUndefined();
    expect(useEditorNavigationStore.getState().opened[7]).toBeUndefined();
    await act(async () => acknowledge({ result: null }));
    expect(focus).toHaveBeenCalledOnce();
    expect(useEditorNavigationStore.getState().opened[7]).toMatchObject({
      backendId: "plugin:example",
      params: { line: 42, column: 7 },
    });
    expect(mocks.dismiss).toHaveBeenCalledWith("pending");
  });
  it("preserves line and column in CodeMirror, and honours unlimited tabs", async () => {
    mocks.maxTabs = "0";
    const { result } = setup({ kind: "codemirror", id: "codemirror" });
    act(() => result.current("one.ts", 42, 7));
    await waitFor(() =>
      expect(useEditorStore.getState().features[7]?.panes.main.tabs).toHaveLength(1),
    );
    act(() => result.current("two.ts"));
    await waitFor(() =>
      expect(useEditorStore.getState().features[7]?.panes.main.tabs).toHaveLength(2),
    );
    expect(useEditorStore.getState().features[7].panes.main.tabs[0]).toMatchObject({
      pendingGoToLine: 42,
      pendingGoToColumn: 7,
    });
  });
  it("still routes file opens to CodeMirror while recovered plugins wait for unsaved work", async () => {
    const backend = vi.fn().mockResolvedValue({ result: null });
    releases.push(
      editorSurfaces.register("7:editor:example", { requestBackend: backend, focus: vi.fn() }),
    );
    const editor = useEditorStore.getState();
    editor.initFeature(7);
    editor.openFile(7, "main", "dirty.ts");
    editor.setDirty(7, "main", "dirty.ts", true);
    const { result } = setup();
    act(() => result.current("another.ts"));
    await waitFor(() =>
      expect(useEditorStore.getState().features[7].panes.main.activeFilePath).toBe("another.ts"),
    );
    expect(backend).not.toHaveBeenCalled();
    expect(useEditorStore.getState().features[7].panes.main.tabs).toEqual(
      expect.arrayContaining([expect.objectContaining({ filePath: "dirty.ts", isDirty: true })]),
    );
    act(() => editor.setDirty(7, "main", "dirty.ts", false));
    act(() => result.current("plugin.ts"));
    await waitFor(() =>
      expect(backend).toHaveBeenCalledExactlyOnceWith("files.open", { path: "plugin.ts" }),
    );
  });
  it.each([false, true])(
    "keeps the user's tab when the editor target is still loading (returned: %s)",
    async (returns) => {
      const target = { kind: "codemirror", id: "codemirror" } as const;
      const { result } = setup(target);
      let finishRead!: (value: EditorTarget) => void;
      mocks.read.mockImplementationOnce(
        () =>
          new Promise<EditorTarget>((resolve) => {
            finishRead = resolve;
          }),
      );
      const focusedTab = () =>
        getFocusedTab(selectFeatureLayout(7)(useFeatureLayoutStore.getState()));

      expect(focusedTab()).toBe("agent");
      act(() => result.current("from-conversation.ts"));
      expect(mocks.read).toHaveBeenCalledOnce();
      act(() => activateFeatureTab(7, "terminal"));
      expect(focusedTab()).toBe("terminal");
      if (returns) act(() => activateFeatureTab(7, "agent"));

      await act(async () => finishRead(target));
      expect(useEditorStore.getState().features[7]?.panes.main.activeFilePath).toBe(
        "from-conversation.ts",
      );
      expect(focusedTab()).toBe(returns ? "agent" : "terminal");
      expect(mocks.dismiss).toHaveBeenCalledWith("pending");
    },
  );
  it("opens a file in a cold plugin without revealing the editor after a tab change", async () => {
    const { result } = setup();
    let finishRead!: (value: EditorTarget) => void;
    mocks.read.mockImplementationOnce(
      () =>
        new Promise<EditorTarget>((resolve) => {
          finishRead = resolve;
        }),
    );
    const focus = vi.fn();
    const backend = vi.fn().mockResolvedValue({ result: null });
    const mount = vi.fn();
    releases.push(registerTabMountListener(7, mount));

    act(() => result.current("cold.ts"));
    act(() => activateFeatureTab(7, "terminal"));
    await act(async () => finishRead(external));
    expect(mount).toHaveBeenCalledExactlyOnceWith("editor");
    expect(backend).not.toHaveBeenCalled();
    releases.push(editorSurfaces.register("7:editor:example", { requestBackend: backend, focus }));

    await waitFor(() =>
      expect(useEditorNavigationStore.getState().opened[7]?.params.path).toBe("cold.ts"),
    );
    expect(backend).toHaveBeenCalledExactlyOnceWith("files.open", { path: "cold.ts" });
    expect(getFocusedTab(selectFeatureLayout(7)(useFeatureLayoutStore.getState()))).toBe(
      "terminal",
    );
    expect(focus).not.toHaveBeenCalled();
    expect(mocks.error).not.toHaveBeenCalled();
    expect(useEditorNavigationStore.getState().fallbacks[7]).toBeUndefined();
    expect(mocks.dismiss).toHaveBeenCalledWith("pending");
  });
  it("preserves the custom tab the user selects while the editor target is loading", async () => {
    const { result } = setup();
    let finishRead!: (value: EditorTarget) => void;
    mocks.read.mockImplementationOnce(
      () =>
        new Promise<EditorTarget>((resolve) => {
          finishRead = resolve;
        }),
    );
    const mount = vi.fn();
    releases.push(registerTabMountListener(7, mount));
    setReplacedTabs(7, { editor: "replacement" }, { editor: "replacement" });

    act(() => result.current("deferred.ts"));
    act(() => activateFeatureTab(7, "editor"));
    await act(async () => finishRead(external));

    expect(mount).not.toHaveBeenCalled();
    expect(builtinFallbacks(7)).toEqual({});
    expect(useEditorNavigationStore.getState().fallbacks[7]).toBeUndefined();
    expect(mocks.dismiss).toHaveBeenCalledWith("pending");
  });
  it.each([false, true])(
    "opens an acknowledged file without reclaiming focus after leaving the visible editor (returned: %s)",
    async (returns) => {
      let acknowledge!: (value: { result: null }) => void;
      const backend = vi.fn(
        () =>
          new Promise<{ result: null }>((resolve) => {
            acknowledge = resolve;
          }),
      );
      const focus = vi.fn();
      releases.push(
        editorSurfaces.register("7:editor:example", { requestBackend: backend, focus }),
      );
      useFeatureLayoutStore.getState().splitTabAt(7, "editor", "root", "right");
      const { result } = setup();
      act(() => result.current("main.ts"));
      await waitFor(() => expect(backend).toHaveBeenCalledOnce());
      act(() => activateFeatureTab(7, "agent"));
      const layout = () => selectFeatureLayout(7)(useFeatureLayoutStore.getState());
      expect(isTabVisible(layout(), "editor")).toBe(true);
      expect(getFocusedTab(layout())).toBe("agent");
      if (returns) act(() => activateFeatureTab(7, "editor"));
      await act(async () => acknowledge({ result: null }));
      expect(focus).not.toHaveBeenCalled();
      expect(useEditorNavigationStore.getState().opened[7]?.params.path).toBe("main.ts");
      expect(getFocusedTab(layout())).toBe(returns ? "editor" : "agent");
    },
  );
  it("opens a visible CodeMirror fallback on a backend refusal, without automatic replay", async () => {
    const backend = vi.fn().mockResolvedValue({ error: { code: "REFUSED", message: "Denied" } });
    releases.push(
      editorSurfaces.register("7:editor:example", { requestBackend: backend, focus: vi.fn() }),
    );
    const { result } = setup();
    act(() => result.current("main.ts", 2, 3));
    await waitFor(() =>
      expect(useEditorNavigationStore.getState().fallbacks[7]?.reason).toContain("Denied"),
    );
    expect(useEditorStore.getState().features[7].panes.main.tabs[0]).toMatchObject({
      filePath: "main.ts",
      pendingGoToColumn: 3,
    });
    expect(backend).toHaveBeenCalledOnce();
    expect(mocks.error).toHaveBeenCalled();
  });
  it("opens out-of-workspace files in CodeMirror without tripping a permanent plugin fallback, then returns to the plugin for workspace files", async () => {
    const backend = vi.fn().mockResolvedValue({ result: null });
    const focus = vi.fn();
    releases.push(editorSurfaces.register("7:editor:example", { requestBackend: backend, focus }));
    const { result } = setup();

    act(() => result.current("/tmp/external.md", 8, 2, undefined, { outsideWorkspace: true }));
    await waitFor(() =>
      expect(useEditorStore.getState().features[7]?.panes.main.activeFilePath).toBe(
        "/tmp/external.md",
      ),
    );
    expect(backend).not.toHaveBeenCalled();
    expect(mocks.error).not.toHaveBeenCalled();
    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringContaining("CodeMirror"),
      expect.objectContaining({ id: "editor-outside-worktree:7" }),
    );
    expect(useEditorNavigationStore.getState().fallbacks[7]).toBeUndefined();
    expect(useEditorNavigationStore.getState().builtinOverrides[7]).toMatchObject({
      backendId: "plugin:example",
      reason: expect.stringContaining("CodeMirror"),
    });

    // Opening a workspace file next clears the temporary override and uses the plugin again.
    act(() => result.current("src/workspace.ts", 3));
    await waitFor(() =>
      expect(backend).toHaveBeenCalledExactlyOnceWith("files.open", {
        path: "src/workspace.ts",
        line: 3,
      }),
    );
    expect(useEditorNavigationStore.getState().builtinOverrides[7]).toBeUndefined();
    expect(useEditorNavigationStore.getState().fallbacks[7]).toBeUndefined();
    expect(focus).toHaveBeenCalledOnce();
  });

  it("keeps CodeMirror while an external file has unsaved edits, then resumes the plugin once clean", async () => {
    const backend = vi.fn().mockResolvedValue({ result: null });
    releases.push(
      editorSurfaces.register("7:editor:example", { requestBackend: backend, focus: vi.fn() }),
    );
    const { result } = setup();

    act(() =>
      result.current("/tmp/external.md", undefined, undefined, undefined, {
        outsideWorkspace: true,
      }),
    );
    await waitFor(() =>
      expect(useEditorStore.getState().features[7]?.panes.main.activeFilePath).toBe(
        "/tmp/external.md",
      ),
    );
    act(() => useEditorStore.getState().setDirty(7, "main", "/tmp/external.md", true));

    act(() => result.current("src/in-ws.ts"));
    await waitFor(() =>
      expect(useEditorStore.getState().features[7]?.panes.main.activeFilePath).toBe("src/in-ws.ts"),
    );
    expect(backend).not.toHaveBeenCalled();

    act(() => useEditorStore.getState().setDirty(7, "main", "/tmp/external.md", false));
    act(() => result.current("src/after-save.ts"));
    await waitFor(() =>
      expect(backend).toHaveBeenCalledExactlyOnceWith("files.open", {
        path: "src/after-save.ts",
      }),
    );
    expect(useEditorNavigationStore.getState().builtinOverrides[7]).toBeUndefined();
  });

  it("keeps CodeMirror and Neovim unchanged for out-of-workspace files", async () => {
    const cm = setup({ kind: "codemirror", id: "codemirror" });
    act(() =>
      cm.result.current("/tmp/cm.md", undefined, undefined, undefined, { outsideWorkspace: true }),
    );
    await waitFor(() =>
      expect(useEditorStore.getState().features[7]?.panes.main.activeFilePath).toBe("/tmp/cm.md"),
    );
    expect(useEditorNavigationStore.getState().builtinOverrides[7]).toBeUndefined();
    expect(mocks.info).not.toHaveBeenCalled();

    const nvim = setup({ kind: "neovim", id: "neovim" });
    act(() =>
      nvim.result.current("/tmp/nvim.md", 5, undefined, undefined, { outsideWorkspace: true }),
    );
    await waitFor(() =>
      expect(mocks.nativeOpen).toHaveBeenCalledWith(
        7,
        { path: "/tmp/nvim.md", line: 5 },
        expect.any(Function),
        expect.any(Function),
      ),
    );
    expect(useEditorNavigationStore.getState().builtinOverrides[7]).toBeUndefined();
    expect(mocks.info).not.toHaveBeenCalled();
  });

  it("ignores a delayed response after a confirmed editor-setting change", async () => {
    let acknowledge!: (value: { result: null }) => void;
    const backend = vi.fn(
      () =>
        new Promise<{ result: null }>((resolve) => {
          acknowledge = resolve;
        }),
    );
    const focus = vi.fn();
    releases.push(editorSurfaces.register("7:editor:example", { requestBackend: backend, focus }));
    const { result, client } = setup();
    act(() => result.current("old.ts"));
    await waitFor(() => expect(backend).toHaveBeenCalled());
    client.setQueryData(getGetWorkspaceSettingQueryKey("editor_backend"), { value: "codemirror" });
    await act(async () => acknowledge({ result: null }));
    expect(focus).not.toHaveBeenCalled();
    expect(useEditorNavigationStore.getState().opened[7]).toBeUndefined();
  });
});
