import { uiI18n } from "@/lib/i18n/ui";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useEditorSave } from "./useEditorSave";
import { useExcalidrawSave } from "./useExcalidrawSave";

const { mutate, read, setDirty, toastError, track, drawing } = vi.hoisted(() => ({
  track: vi.fn(),
  drawing: { filePath: "drawing.excalidraw", buffer: {} },
  mutate: vi.fn(),
  read: vi.fn(),
  setDirty: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("@/api/generated", () => ({
  useWriteFile: () => ({ mutateAsync: mutate }),
  readFile: read,
  getReadFileQueryKey: (params: unknown) => ["/api/editor/read", params],
}));
vi.mock("@/stores/editor-store", () => ({
  useEditorStore: (select: (state: Record<string, unknown>) => unknown) =>
    select({
      setDirty,
      changePendingWrites: track,
      features: { 2: { panes: { pane: { tabs: [drawing] } } } },
    }),
}));
vi.mock("@/lib/api-errors", () => ({
  toastError,
  apiErrorMessage: (error: unknown, fallback: string) =>
    error instanceof Error && error.message ? error.message : fallback,
}));
const views: EditorView[] = [];
beforeEach(() => {
  mutate.mockReset().mockResolvedValue({ revision: "saved" });
  read.mockReset();
  setDirty.mockClear();
  track.mockClear();
  toastError.mockClear();
});
afterEach(() => views.splice(0).forEach((view) => view.destroy()));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function setup(
  beforeWrite = vi.fn(async () => {}),
  gitResult = false,
  options?: {
    filePath?: string;
    resolvedPath?: string;
    origin?: "workspace" | "main_repository" | "external";
    seedCache?: boolean;
  },
) {
  const filePath = options?.filePath ?? "test.ts";
  const resolvedPath = options?.resolvedPath ?? `/repo/${filePath}`;
  const origin = options?.origin ?? "workspace";
  const view = new EditorView({ state: EditorState.create({ doc: "original" }) });
  views.push(view);
  const viewRef = { current: view };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (options?.seedCache !== false) {
    client.setQueryData(
      ["/api/editor/read", { project_id: 1, feature_id: 2, file_path: filePath }],
      {
        content: "original",
        revision: "revision-original",
        line_count: 1,
        large: false,
        resolved_path: resolvedPath,
        origin,
        readonly: false,
        remapped: false,
      },
    );
  }
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(
    ({ content }) =>
      useEditorSave({
        projectId: 1,
        featureId: 2,
        paneId: "pane",
        filePath,
        content,
        revision: gitResult ? undefined : "revision-" + content,
        viewRef,
        beforeWrite,
      }),
    { wrapper, initialProps: { content: "original" } },
  );
  const edit = (insert: string) =>
    act(() => {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert } });
      hook.result.current.onDocChange(view.state.doc);
    });
  return { ...hook, view, viewRef, client, edit, beforeWrite };
}

describe("save and reload ordering", () => {
  it("keeps typing after a slow save dirty and never replaces the live document", async () => {
    const h = setup();
    h.edit("save snapshot");
    const pending = deferred<{ revision: string }>();
    mutate.mockReturnValue(pending.promise);
    let saving!: Promise<void>;
    await act(async () => {
      saving = h.result.current.save();
    });
    expect(h.result.current.isSaving).toBe(true);
    h.edit("typing during save");
    await act(async () => {
      pending.resolve({ revision: "first-save" });
      await saving;
    });
    expect(mutate).toHaveBeenCalledWith({
      data: expect.objectContaining({ content: "save snapshot" }),
    });
    expect(h.view.state.doc.toString()).toBe("typing during save");
    expect(setDirty).not.toHaveBeenCalledWith(2, "pane", "test.ts", false);
  });

  it("serializes overlapping saves and captures the newest buffer for queued writes", async () => {
    const h = setup();
    const pending = deferred<{ revision: string }>();
    mutate.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ revision: "saved" });
    h.edit("first");
    let a!: Promise<void>, b!: Promise<void>;
    await act(async () => {
      a = h.result.current.save();
    });
    h.edit("second");
    await act(async () => {
      b = h.result.current.save();
    });
    expect(mutate).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve({ revision: "first-save" });
      await Promise.all([a, b]);
    });
    expect(mutate.mock.calls.map((call) => call[0].data.content)).toEqual(["first", "second"]);
    expect(mutate.mock.calls.map((call) => call[0].data.expected_revision)).toEqual([
      "revision-original",
      "first-save",
    ]);
    expect(setDirty).toHaveBeenLastCalledWith(2, "pane", "test.ts", false);
  });

  it("autosaves without invoking format-on-save", async () => {
    const h = setup();
    h.edit("user requested spacing");
    await act(async () => {
      await h.result.current.saveQuiet();
    });
    expect(h.beforeWrite).not.toHaveBeenCalled();
    expect(mutate).toHaveBeenCalledWith({
      data: expect.objectContaining({ content: "user requested spacing" }),
    });
    expect(h.result.current.autoSavedVisible).toBe(true);
  });

  it("pauses autosave and rejects ordinary saves on conflict, but permits explicit overwrite", async () => {
    const h = setup();
    h.edit("mine");
    h.rerender({ content: "outside" });
    await act(async () => {
      await h.result.current.saveQuiet();
      await h.result.current.save();
    });
    expect(mutate).not.toHaveBeenCalled();
    expect(h.result.current.errorMessage).toContain("File changed on disk");
    await act(async () => {
      await h.result.current.overwriteDisk();
    });
    expect(mutate).toHaveBeenCalledWith({ data: expect.objectContaining({ content: "mine" }) });
    expect(h.result.current.diskChanged).toBe(false);
  });

  it("reloads fresh disk content explicitly and does not autosave the reloaded document", async () => {
    const h = setup();
    h.edit("mine");
    h.rerender({ content: "outside" });
    read.mockResolvedValue({ content: "latest on disk", line_count: 1, large: false });
    await act(async () => {
      await h.result.current.reloadFromDisk();
      await h.result.current.saveQuiet();
    });
    expect(h.view.state.doc.toString()).toBe("latest on disk");
    expect(h.result.current.diskChanged).toBe(false);
    expect(mutate).not.toHaveBeenCalled();
  });

  it("preserves edits made while a reload is in flight", async () => {
    const h = setup();
    h.edit("mine");
    h.rerender({ content: "outside" });
    const pending = deferred<{ content: string }>();
    read.mockReturnValue(pending.promise);
    let reloading!: Promise<void>;
    await act(async () => {
      reloading = h.result.current.reloadFromDisk();
    });
    h.edit("new typing");
    await act(async () => {
      pending.resolve({ content: "disk" });
      await reloading;
    });
    expect(h.view.state.doc.toString()).toBe("new typing");
    expect(h.result.current.errorMessage).toContain("buffer changed while reloading");
  });

  it("keeps edits and conflict after failed reload, and can retry", async () => {
    const h = setup();
    h.edit("mine");
    h.rerender({ content: "outside" });
    read.mockRejectedValueOnce(new Error("Disk unavailable"));
    await act(async () => {
      await h.result.current.reloadFromDisk();
    });
    expect(h.view.state.doc.toString()).toBe("mine");
    expect(h.result.current.diskChanged).toBe(true);
    expect(h.result.current.errorMessage).toBe("Disk unavailable");
    read.mockResolvedValue({ content: "recovered disk" });
    await act(async () => {
      await h.result.current.reloadFromDisk();
    });
    expect(h.view.state.doc.toString()).toBe("recovered disk");
  });

  it("does not poison the save queue after a write failure", async () => {
    const h = setup();
    h.edit("mine");
    mutate.mockRejectedValueOnce(new Error("Write failed"));
    await act(async () => {
      await h.result.current.save();
    });
    expect(h.result.current.errorMessage).toBe("Write failed");
    expect(setDirty).not.toHaveBeenCalledWith(2, "pane", "test.ts", false);
    await act(async () => {
      await h.result.current.save();
    });
    expect(h.result.current.errorMessage).toBe(null);
    expect(setDirty).toHaveBeenLastCalledWith(2, "pane", "test.ts", false);
  });

  it("rejects a close-guard save on conflict instead of allowing unsaved edits to be discarded", async () => {
    const h = setup();
    h.edit("mine");
    h.rerender({ content: "outside" });
    await act(async () => {
      await expect(h.result.current.saveForClose()).rejects.toThrow("File changed on disk");
    });
    expect(toastError).not.toHaveBeenCalled();
    expect(h.result.current.errorMessage).toContain("File changed on disk");
    expect(mutate).not.toHaveBeenCalled();
    expect(h.view.state.doc.toString()).toBe("mine");
  });

  it("rejects a close-guard save if newer typing remains unsaved", async () => {
    const h = setup();
    h.edit("snapshot");
    const pending = deferred<{ revision: string }>();
    mutate.mockReturnValue(pending.promise);
    let saved!: Promise<void>;
    await act(async () => {
      saved = h.result.current.saveForClose();
    });
    h.edit("new typing");
    await act(async () => {
      pending.resolve({ revision: "first-save" });
      await expect(saved).rejects.toThrow("still has unsaved changes");
    });
    expect(h.view.state.doc.toString()).toBe("new typing");
  });

  it("cancels stale file reads before reconciling a completed write", async () => {
    const h = setup();
    const pending = deferred<string>();
    const key = ["/api/editor/read", { project_id: 1, feature_id: 2, file_path: "test.ts" }];
    const staleRead = h.client
      .fetchQuery({ queryKey: key, queryFn: () => pending.promise })
      .catch(() => "cancelled");
    h.edit("new saved value");
    await act(async () => {
      await h.result.current.save();
      pending.resolve("stale disk");
      await staleRead;
    });
    expect(h.client.getQueryData(key)).toEqual(
      expect.objectContaining({ content: "new saved value" }),
    );
  });
  it("reports a conflict arriving while manual-save formatting is pending", async () => {
    const formatting = deferred<void>();
    const h = setup(vi.fn(() => formatting.promise));
    h.edit("mine");
    let saving!: Promise<void>;
    await act(async () => {
      saving = h.result.current.save();
    });
    h.rerender({ content: "external while formatting" });
    await act(async () => {
      formatting.resolve();
      await saving;
    });
    expect(mutate).not.toHaveBeenCalled();
    expect(h.result.current.errorMessage).toContain("File changed on disk");
    expect(toastError).toHaveBeenCalled();
  });

  it.each([
    ["", 0],
    ["one", 1],
    ["one\n", 1],
    ["one\ntwo", 2],
    ["one\n\n", 2],
  ])("uses document metadata for the saved line count of %j", async (content, lineCount) => {
    const h = setup();
    h.edit(content);
    await act(async () => {
      await h.result.current.save();
    });
    const key = ["/api/editor/read", { project_id: 1, feature_id: 2, file_path: "test.ts" }];
    expect(h.client.getQueryData(key)).toEqual({
      content,
      revision: "saved",
      line_count: lineCount,
      large: false,
      resolved_path: "/repo/test.ts",
      origin: "workspace",
      readonly: false,
      remapped: false,
    });
  });

  it("saves tabs opened on a main-repository path directly and preserves origin metadata", async () => {
    const mainPath = "/main-repo/local_only/notes.md";
    const h = setup(undefined, false, {
      filePath: mainPath,
      resolvedPath: mainPath,
      origin: "main_repository",
    });
    h.edit("edited note");
    await act(async () => {
      await h.result.current.save();
    });
    expect(mutate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        project_id: 1,
        feature_id: 2,
        file_path: mainPath,
        content: "edited note",
      }),
    });
    const key = ["/api/editor/read", { project_id: 1, feature_id: 2, file_path: mainPath }];
    expect(h.client.getQueryData(key)).toEqual(
      expect.objectContaining({
        content: "edited note",
        resolved_path: mainPath,
        origin: "main_repository",
        remapped: false,
      }),
    );
  });

  it("never redirects a worktree save to the main repo even if a read refetch returns remapped metadata", async () => {
    const h = setup(undefined, false, {
      filePath: "foo.ts",
      resolvedPath: "/worktrees/wt/foo.ts",
      origin: "workspace",
    });
    // Simulate a watcher invalidation whose refetch returned main-repo fallback metadata.
    const key = ["/api/editor/read", { project_id: 1, feature_id: 2, file_path: "foo.ts" }];
    h.client.setQueryData(key, {
      content: "original",
      revision: "revision-original",
      line_count: 1,
      large: false,
      resolved_path: "/main-repo/foo.ts",
      origin: "main_repository",
      readonly: false,
      remapped: true,
    });
    h.edit("must stay in worktree");
    mutate.mockRejectedValueOnce({
      isAxiosError: true,
      response: {
        status: 409,
        data: { code: "EDITOR_FILE_CONFLICT", details: { revision: "missing" } },
      },
    });
    await act(async () => {
      await h.result.current.save();
    });
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        project_id: 1,
        feature_id: 2,
        file_path: "foo.ts",
        content: "must stay in worktree",
      }),
    });
    expect(mutate.mock.calls[0][0].data.file_path).not.toBe("/main-repo/foo.ts");
    expect(h.result.current.diskChanged).toBe(true);
    expect(setDirty).not.toHaveBeenCalledWith(2, "pane", "foo.ts", false);
  });

  it("does not fabricate workspace cache metadata when the read-file entry is absent", async () => {
    const h = setup(undefined, false, { seedCache: false });
    const invalidateSpy = vi.spyOn(h.client, "invalidateQueries");
    h.edit("new content");
    await act(async () => {
      await h.result.current.save();
    });
    const key = ["/api/editor/read", { project_id: 1, feature_id: 2, file_path: "test.ts" }];
    expect(h.client.getQueryData(key)).toBeUndefined();
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: key, exact: true });
  });
});

describe("editor save error localization", () => {
  afterEach(async () => {
    await act(async () => {
      await uiI18n.changeLanguage("en");
    });
    uiI18n.removeResourceBundle("fr", "ui");
  });

  it.each(["upstream", "fallback", "conflict"] as const)(
    "updates persistent %s errors without re-emitting the toast",
    async (source) => {
      const h = setup();
      h.edit("keep these edits");
      if (source === "conflict") h.rerender({ content: "outside" });
      else mutate.mockRejectedValue(source === "upstream" ? new Error("Disk unavailable") : null);
      await act(async () => {
        await h.result.current.save();
      });
      const english = h.result.current.errorMessage;
      expect(english).toEqual(source === "upstream" ? "Disk unavailable" : expect.any(String));
      expect(toastError).toHaveBeenCalledTimes(1);

      uiI18n.addResourceBundle("fr", "ui", {
        workspace: {
          editor: {
            save: { syncFailed: "Échec de la synchronisation" },
            useEditorWrite: { diskChanged: "Le fichier a changé sur le disque" },
          },
        },
      });
      await act(async () => {
        await uiI18n.changeLanguage("fr");
      });
      expect(h.result.current.errorMessage).toBe(
        {
          upstream: "Disk unavailable",
          fallback: "Échec de la synchronisation",
          conflict: "Le fichier a changé sur le disque",
        }[source],
      );
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(h.view.state.doc.toString()).toBe("keep these edits");
    },
  );
});

describe("conditional editor writes", () => {
  const conflict = (revision: string) => ({
    isAxiosError: true,
    response: { status: 409, data: { code: "EDITOR_FILE_CONFLICT", details: { revision } } },
  });

  it("uses the original Git result bytes when the diff has no revision", async () => {
    const h = setup(undefined, true);
    h.edit("resolved");
    await act(async () => {
      await h.result.current.save();
    });
    expect(mutate.mock.calls[0][0].data.expected_revision).toBe(
      "0682c5f2076f099c34cfdd15a9e063849ed437a49677e6fcc5b4198c76575be5",
    );
  });

  it.each(["outside", "missing"])(
    "keeps the document on server conflict (%s) and conditions overwrite on the reported revision",
    async (revision) => {
      const h = setup();
      h.edit("mine");
      mutate.mockRejectedValueOnce(conflict(revision));
      await act(async () => {
        await h.result.current.saveQuiet();
      });
      expect(h.result.current.diskChanged).toBe(true);
      expect(h.result.current.autoSavedVisible).toBe(false);
      expect(h.view.state.doc.toString()).toBe("mine");
      expect(setDirty).toHaveBeenLastCalledWith(2, "pane", "test.ts", true);
      h.edit("more typing");
      await act(async () => {
        await h.result.current.saveQuiet();
        await expect(h.result.current.saveForClose()).rejects.toThrow("File changed on disk");
      });
      expect(mutate).toHaveBeenCalledTimes(1);
      mutate.mockRejectedValueOnce(conflict("second"));
      await act(async () => {
        await h.result.current.overwriteDisk();
      });
      expect(h.result.current.diskChanged).toBe(true);
      await act(async () => {
        await h.result.current.overwriteDisk();
      });
      expect(mutate.mock.calls.map(([{ data }]) => data.expected_revision)).toEqual([
        "revision-original",
        revision,
        "second",
      ]);
      expect(h.result.current.diskChanged).toBe(false);
      expect(setDirty).toHaveBeenLastCalledWith(2, "pane", "test.ts", false);
    },
  );

  it("uses the reloaded revision and never publishes an edit after a failed reload", async () => {
    const h = setup();
    h.edit("local");
    mutate.mockRejectedValueOnce(conflict("missing"));
    await act(async () => {
      await h.result.current.save();
    });
    read.mockRejectedValueOnce(new Error("File not found"));
    await act(async () => {
      await h.result.current.reloadFromDisk();
    });
    expect(h.result.current.diskChanged).toBe(true);
    expect(h.view.state.doc.toString()).toBe("local");
    read.mockResolvedValueOnce({ content: "restored", revision: "fresh" });
    await act(async () => {
      await h.result.current.reloadFromDisk();
    });
    h.edit("new");
    await act(async () => {
      await h.result.current.save();
    });
    expect(mutate.mock.calls[1][0].data.expected_revision).toBe("fresh");
  });

  it("does not extend an overwrite decision to a later revision during formatting", async () => {
    const gate = deferred<void>();
    const h = setup(vi.fn(() => gate.promise));
    h.edit("local");
    h.rerender({ content: "one" });
    let saving!: Promise<void>;
    await act(async () => {
      saving = h.result.current.overwriteDisk();
    });
    h.rerender({ content: "two" });
    await act(async () => {
      gate.resolve();
      await saving;
    });
    expect(mutate).not.toHaveBeenCalled();
    expect(h.result.current.diskChanged).toBe(true);
  });
});

it("chains drawing revisions and leaves the scene dirty on a rejected save", async () => {
  const client = new QueryClient();
  const revision = { current: "initial" };
  const onSaved = vi.fn(() => true);
  const serialize = vi.fn().mockReturnValueOnce("first").mockReturnValueOnce("second");
  const { result } = renderHook(
    () =>
      useExcalidrawSave({
        projectId: 1,
        featureId: 2,
        paneId: "pane",
        filePath: "drawing.excalidraw",
        revision,
        serialize,
        onSaved,
      }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  mutate
    .mockResolvedValueOnce({ revision: "published" })
    .mockRejectedValueOnce(new Error("File changed"));
  await act(async () => {
    await Promise.all([result.current.save(), result.current.saveQuiet()]);
  });
  expect(mutate.mock.calls.map(([{ data }]) => data.expected_revision)).toEqual([
    "initial",
    "published",
  ]);
  expect(track.mock.calls).toEqual(
    [1, 1, -1, -1].map((delta) => [2, "pane", drawing.buffer, delta]),
  );
  expect(revision.current).toBe("published");
  expect(onSaved).toHaveBeenCalledTimes(1);
  expect(setDirty).toHaveBeenCalledTimes(1);
  expect(toastError).toHaveBeenCalledTimes(1);
  expect(result.current.autoSavedVisible).toBe(false);

  serialize.mockReturnValue("third");
  mutate.mockRejectedValueOnce(new Error("File changed"));
  await expect(result.current.saveForClose()).rejects.toThrow("File changed");
  expect(setDirty).toHaveBeenCalledTimes(1);

  onSaved.mockReturnValueOnce(false);
  await expect(result.current.saveForClose()).rejects.toThrow("unsaved changes");
  expect(setDirty).toHaveBeenLastCalledWith(2, "pane", "drawing.excalidraw", true);
  await result.current.saveForClose();
  expect(setDirty).toHaveBeenLastCalledWith(2, "pane", "drawing.excalidraw", false);
});
