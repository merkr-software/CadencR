import { useGetBlame } from "@/api/generated";
import { WorkspaceGitContext } from "@/hooks/useProjectGit";
import { Text } from "@codemirror/state";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@/test-utils";
import CodeMirrorEditor from "../CodeMirrorEditor";
import { clampEditorLineNumber } from "../editor-lines";
import { gitBlameExtension } from "../git-blame-extension";
import { getLanguageExtension, isMarkdownFile } from "../language-extensions";
import { useGitGutter } from "@/lib/editor/git-gutter/useGitGutter";
import { useLsp } from "@/lib/lsp/useLsp";

vi.mock("@codemirror/state", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@codemirror/state")>()),
  Compartment: class {
    of = vi.fn(() => []);
    reconfigure = vi.fn(() => ({}));
  },
  // `editor-buffer-keymap` uses Prec.highest to ensure its bindings win over
  // the default CodeMirror keymap. Tests don't exercise key dispatch, so a
  // pass-through stub is sufficient.
  Prec: { highest: <T,>(extension: T): T => extension },
}));

// Mock CodeMirror view — only EditorView is imported directly by CodeMirrorEditor now
vi.mock("@codemirror/view", () => {
  class MockEditorView {
    static updateListener = { of: vi.fn(() => []) };
    destroy = vi.fn();
    dispatch = vi.fn();
    focus = vi.fn();
    state = { doc: { toString: () => "", length: 0 }, selection: { main: { head: 0 } } };
  }
  return {
    EditorView: MockEditorView,
    lineNumbers: vi.fn(() => []),
    highlightActiveLine: vi.fn(() => []),
    drawSelection: vi.fn(() => []),
    keymap: { of: vi.fn(() => []) },
  };
});

interface MockEditorProps {
  className?: string;
  initialContent?: string;
  readOnly?: boolean;
  onSave: () => void;
  onDocChange: (doc: Text) => void;
  editorViewRef?: React.MutableRefObject<unknown>;
}
const baseEditorProps = vi.fn<(props: MockEditorProps) => void>();

// Mock BaseCodeMirrorEditor to render a simple div with the className
let mockViewDoc = "";
const mockEditorDispatch = vi.fn(
  (transaction: { changes?: { from: number; to: number; insert: string | Text } }) => {
    const changes = transaction.changes;
    if (!changes) return;
    mockViewDoc = `${mockViewDoc.slice(0, changes.from)}${changes.insert}${mockViewDoc.slice(
      changes.to,
    )}`;
  },
);

vi.mock("../BaseCodeMirrorEditor", () => ({
  default: ({
    className,
    initialContent,
    readOnly,
    onSave,
    onDocChange,
    editorViewRef,
  }: MockEditorProps) => {
    baseEditorProps({ className, initialContent, readOnly, onSave, onDocChange });
    if (mockViewDoc.length === 0) mockViewDoc = initialContent ?? "";
    if (editorViewRef && !editorViewRef.current) {
      editorViewRef.current = {
        state: {
          get doc() {
            return Text.of(mockViewDoc.split("\n"));
          },
          selection: { main: { head: 0 } },
        },
        dispatch: mockEditorDispatch,
        destroy: vi.fn(),
      };
    }
    return (
      <div className={className} data-testid="base-editor" data-initial-content={initialContent} />
    );
  },
}));

vi.mock("../language-extensions", () => ({
  getFileExtension: (p: string) => p.split(".").at(-1)?.toLowerCase() ?? "",
  getLanguageExtension: vi.fn(() => null),
  isMarkdownFile: vi.fn(() => false),
}));

vi.mock("../editorSaveRegistry", () => ({
  registerSave: vi.fn(),
  unregisterSave: vi.fn(),
}));

vi.mock("../git-blame-extension", () => ({
  gitBlameExtension: vi.fn(() => []),
}));

vi.mock("../editor-search/search-extension", () => ({
  bufferSearchExtension: vi.fn(() => []),
}));

vi.mock("@/lib/editor/git-gutter/useGitGutter", () => ({
  useGitGutter: vi.fn(() => ({ extension: [], baseline: null })),
}));

vi.mock("@/lib/editor/git-gutter/git-gutter-extension", () => ({
  setGitGutterBaseline: { of: vi.fn(() => ({})) },
}));

vi.mock("../editor-search/EditorSearchPanel", () => ({
  default: () => null,
}));

vi.mock("@/components/Markdown", () => ({
  Markdown: ({ content }: { content: string }) => (
    <div data-testid="markdown-preview">{content}</div>
  ),
}));

vi.mock("@/hooks/useShortcut", () => ({
  useShortcut: vi.fn(),
  useScopedShortcut: vi.fn(),
  useScopedGlobalShortcutById: vi.fn(),
}));

let mockReadFileReturn: { data: unknown; isLoading: boolean; error: Error | null } = {
  data: undefined,
  isLoading: true,
  error: null,
};

interface BlameLine {
  line: number;
  sha: string;
  author: string;
  date: string;
}
let mockBlameReturn: { data: { lines: BlameLine[] } | undefined } = { data: undefined };

const mockWrite = vi.fn();
vi.mock("@/api/generated", () => ({
  getReadFileQueryKey: (params?: unknown) => ["/api/editor/read", params] as const,
  useReadFile: vi.fn(() => mockReadFileReturn),
  useWriteFile: vi.fn(() => ({ mutateAsync: mockWrite })),
  useGetBlame: vi.fn(() => mockBlameReturn),
  useGetFeatureWorkingDir: vi.fn(() => ({ data: undefined })),
  // Consumed by useEditorFormat → useProjectEditorTooling.
  useGetProjectSettings: vi.fn(() => ({ data: undefined })),
  format: vi.fn(),
}));

// Workspace defaults for editor tooling now come from the batched list endpoint.
vi.mock("@/api/settings", () => ({
  useGetWorkspaceSettings: vi.fn(() => ({ data: [] })),
  settingsArrayToMap: () => ({}),
}));

vi.mock("@/lib/lsp/useLsp", () => ({
  useLsp: vi.fn(() => ({
    extension: [],
    status: "unsupported",
    languageId: null,
    errorMessage: undefined,
  })),
}));

const mockSetDirty = vi.fn();

vi.mock("@/stores/editor-store", () => ({
  useEditorStore: vi.fn((selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      setDirty: mockSetDirty,
      setCursorPosition: vi.fn(),
      features: {
        1: {
          panes: {
            "pane-1": {
              tabs: [{ filePath: "/test.ts", cursorPosition: { line: 1, col: 1 } }],
            },
          },
        },
      },
    }),
  ),
}));

let mockDebouncedSettings: Record<string, string> = {};

vi.mock("@/hooks/useSetting", () => ({
  useSetting: vi.fn((key: string) => ({
    value: mockDebouncedSettings[key] ?? "false",
  })),
}));

vi.mock("@/hooks/useEditorLanguage", () => ({
  useEditorLanguage: vi.fn(() => ({
    languageId: "typescript",
    detectedLanguageId: "typescript",
    inheritedLanguageId: "typescript",
    preference: "auto",
    applyToExtension: false,
    extension: "ts",
    isLoading: false,
    isSaving: false,
    loadError: null,
    canSave: true,
    save: vi.fn(),
    retry: vi.fn(),
  })),
}));

const defaultProps = {
  filePath: "/test.ts",
  projectId: 42,
  paneId: "pane-1",
  featureId: 1,
  searchOpen: false,
  searchReopenSignal: 0,
  onCloseSearch: () => {},
};

beforeEach(() => {
  mockReadFileReturn = { data: undefined, isLoading: true, error: null };
  mockBlameReturn = { data: undefined };
  mockDebouncedSettings = {};
  mockViewDoc = "";
  mockEditorDispatch.mockClear();
  baseEditorProps.mockClear();
  mockSetDirty.mockClear();
  mockWrite.mockReset().mockResolvedValue({ revision: "saved" });
  vi.mocked(gitBlameExtension).mockClear();
  vi.mocked(getLanguageExtension).mockClear();
  vi.mocked(useGetBlame).mockClear();
  vi.mocked(useGitGutter).mockClear();
  vi.mocked(useLsp).mockClear();
  vi.mocked(isMarkdownFile).mockReset().mockReturnValue(false);
});

describe("CodeMirrorEditor", () => {
  it("renders a spinner and does not mount the editor while loading", () => {
    mockReadFileReturn = { data: undefined, isLoading: true, error: null };
    const { container } = render(<CodeMirrorEditor {...defaultProps} />);

    expect(container.querySelector(".animate-spin")).toBeInTheDocument();
    expect(screen.queryByTestId("base-editor")).not.toBeInTheDocument();
    expect(baseEditorProps).not.toHaveBeenCalled();
  });

  it("renders an error message and does not mount the editor on error", () => {
    mockReadFileReturn = { data: undefined, isLoading: false, error: new Error("Not found") };
    render(<CodeMirrorEditor {...defaultProps} />);

    expect(screen.getByText("Not found")).toBeInTheDocument();
    expect(screen.queryByTestId("base-editor")).not.toBeInTheDocument();
    expect(baseEditorProps).not.toHaveBeenCalled();
  });

  it("mounts the editor with initialContent once data is loaded", () => {
    mockReadFileReturn = { data: { content: "hello" }, isLoading: false, error: null };
    const { container } = render(<CodeMirrorEditor {...defaultProps} />);

    expect(container.querySelector(".animate-spin")).not.toBeInTheDocument();
    expect(screen.getByTestId("base-editor")).toBeInTheDocument();
    expect(baseEditorProps).toHaveBeenCalledWith(
      expect.objectContaining({ initialContent: "hello" }),
    );
  });

  it("renders status bar with language and position", () => {
    mockReadFileReturn = { data: { content: "hello" }, isLoading: false, error: null };
    render(<CodeMirrorEditor {...defaultProps} />);

    expect(screen.getByText("Ln 1, Col 1")).toBeInTheDocument();
    expect(screen.getByText("TypeScript")).toBeInTheDocument();
    expect(screen.getByText("UTF-8")).toBeInTheDocument();
  });

  it("applies the resolved language to syntax highlighting and LSP", () => {
    mockReadFileReturn = { data: { content: "hello" }, isLoading: false, error: null };
    render(<CodeMirrorEditor {...defaultProps} />);

    expect(getLanguageExtension).toHaveBeenCalledWith("/test.ts", "typescript");
    expect(useLsp).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: "/test.ts", editorLanguageId: "typescript" }),
    );
  });

  it("opens a plain file without requesting blame or displaying cached history", () => {
    mockDebouncedSettings["editor_git_blame"] = "true";
    mockBlameReturn = { data: { lines: [{ line: 1, sha: "abc", author: "x", date: "now" }] } };
    mockReadFileReturn = { data: { content: "hello" }, isLoading: false, error: null };
    render(
      <WorkspaceGitContext
        value={{ hasGit: false, branch: undefined, error: null, retry: vi.fn() }}
      >
        <CodeMirrorEditor {...defaultProps} />
      </WorkspaceGitContext>,
    );
    expect(screen.getByTestId("base-editor")).toBeInTheDocument();
    expect(useGetBlame).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        query: expect.objectContaining({ enabled: false }),
      }),
    );
    expect(gitBlameExtension).not.toHaveBeenCalled();
  });

  it("applies the blame extension once the editor mounts even if blame data arrived earlier", () => {
    // Blame is enabled and blame data is already available, but the file content
    // hasn't loaded yet — so the editor isn't mounted on the first render.
    mockDebouncedSettings["editor_git_blame"] = "true";
    mockBlameReturn = { data: { lines: [{ line: 1, sha: "abc", author: "x", date: "now" }] } };
    mockReadFileReturn = { data: undefined, isLoading: true, error: null };

    const { rerender } = render(<CodeMirrorEditor {...defaultProps} />);

    // Spinner state: editor not mounted, blame extension not constructed.
    expect(screen.queryByTestId("base-editor")).not.toBeInTheDocument();
    expect(gitBlameExtension).not.toHaveBeenCalled();

    // File content arrives → editor mounts → blame effect must re-run.
    mockReadFileReturn = { data: { content: "hello" }, isLoading: false, error: null };
    rerender(<CodeMirrorEditor {...defaultProps} onCloseSearch={() => {}} />);

    expect(screen.getByTestId("base-editor")).toBeInTheDocument();
    expect(gitBlameExtension).toHaveBeenCalledWith(mockBlameReturn.data?.lines);
  });

  it("does not clear unsaved work on mount while disk data is loading", () => {
    mockReadFileReturn = { data: undefined, isLoading: true, error: null };
    render(<CodeMirrorEditor {...defaultProps} />);
    expect(mockSetDirty).not.toHaveBeenCalled();
  });

  it("applies refetched disk content when the clean editor was mounted from stale cache", () => {
    mockReadFileReturn = { data: { content: "old disk" }, isLoading: false, error: null };
    const { rerender } = render(<CodeMirrorEditor {...defaultProps} />);

    expect(mockViewDoc).toBe("old disk");

    mockReadFileReturn = { data: { content: "new disk" }, isLoading: false, error: null };
    rerender(<CodeMirrorEditor {...defaultProps} onCloseSearch={() => {}} />);

    expect(mockEditorDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        changes: { from: 0, to: "old disk".length, insert: Text.of(["new disk"]) },
      }),
    );
    expect(mockViewDoc).toBe("new disk");
  });

  it("does not overwrite unsaved editor changes when disk content refetches", () => {
    mockReadFileReturn = { data: { content: "old disk" }, isLoading: false, error: null };
    const { rerender } = render(<CodeMirrorEditor {...defaultProps} />);
    mockViewDoc = "local edit";

    mockReadFileReturn = { data: { content: "new disk" }, isLoading: false, error: null };
    rerender(<CodeMirrorEditor {...defaultProps} onCloseSearch={() => {}} />);

    expect(mockEditorDispatch).not.toHaveBeenCalledWith({
      changes: { from: 0, to: "old disk".length, insert: "new disk" },
    });
    expect(mockViewDoc).toBe("local edit");
  });

  it("keeps the mounted buffer after a background disk read fails", () => {
    mockReadFileReturn = { data: { content: "original" }, isLoading: false, error: null };
    const { rerender } = render(<CodeMirrorEditor {...defaultProps} />);
    mockViewDoc = "unsaved typing";
    mockReadFileReturn = { ...mockReadFileReturn, error: new Error("File unavailable") };
    rerender(<CodeMirrorEditor {...defaultProps} onCloseSearch={() => {}} />);
    expect(screen.getByTestId("base-editor")).toBeInTheDocument();
    expect(screen.getByText("Disk check failed")).toBeInTheDocument();
    expect(mockViewDoc).toBe("unsaved typing");
  });

  it("clamps invalid pending go-to lines to the document range", () => {
    expect(clampEditorLineNumber(0, 213)).toBe(1);
    expect(clampEditorLineNumber(-5, 213)).toBe(1);
    expect(clampEditorLineNumber(999, 213)).toBe(213);
    expect(clampEditorLineNumber(10, 213)).toBe(10);
  });

  describe("markdown preview", () => {
    it("does not render the preview toggle for non-markdown files", () => {
      vi.mocked(isMarkdownFile).mockReturnValue(false);
      mockReadFileReturn = { data: { content: "x" }, isLoading: false, error: null };
      render(<CodeMirrorEditor {...defaultProps} />);

      expect(screen.queryByRole("button", { name: /preview/i })).not.toBeInTheDocument();
    });

    it("toggles between editor and preview when the status-bar button is clicked", async () => {
      vi.mocked(isMarkdownFile).mockReturnValue(true);
      mockReadFileReturn = {
        data: { content: "# hello" },
        isLoading: false,
        error: null,
      };
      // Simulate an in-progress edit so the snapshot is the live doc, not
      // the originally-loaded content.
      mockViewDoc = "# live edit";
      render(<CodeMirrorEditor {...defaultProps} filePath="/notes.md" onCloseSearch={vi.fn()} />);

      // Editor visible, preview hidden.
      expect(screen.getByTestId("base-editor")).not.toHaveClass("hidden");
      expect(screen.queryByTestId("markdown-preview")).not.toBeInTheDocument();

      // Click Preview → editor hidden, snapshot of the live doc rendered.
      fireEvent.click(screen.getByRole("button", { name: /preview/i }));
      expect(screen.getByTestId("base-editor")).toHaveClass("hidden");
      const preview = await screen.findByTestId("markdown-preview");
      expect(preview).toHaveTextContent("# live edit");

      // Click Edit → editor visible again, preview gone.
      fireEvent.click(screen.getByRole("button", { name: /edit/i }));
      expect(screen.getByTestId("base-editor")).not.toHaveClass("hidden");
      expect(screen.queryByTestId("markdown-preview")).not.toBeInTheDocument();
    });

    it("closes the search panel when entering preview", () => {
      vi.mocked(isMarkdownFile).mockReturnValue(true);
      mockReadFileReturn = {
        data: { content: "# hi" },
        isLoading: false,
        error: null,
      };
      const onCloseSearch = vi.fn();
      render(
        <CodeMirrorEditor
          {...defaultProps}
          filePath="/notes.md"
          searchOpen
          onCloseSearch={onCloseSearch}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: /preview/i }));
      expect(onCloseSearch).toHaveBeenCalled();
    });

    it("hides Ln/Col in the status bar while previewing", () => {
      vi.mocked(isMarkdownFile).mockReturnValue(true);
      mockReadFileReturn = {
        data: { content: "# hi" },
        isLoading: false,
        error: null,
      };
      render(<CodeMirrorEditor {...defaultProps} filePath="/notes.md" onCloseSearch={vi.fn()} />);

      expect(screen.getByText("Ln 1, Col 1")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /preview/i }));
      expect(screen.queryByText(/Ln 1, Col 1/)).not.toBeInTheDocument();
    });
  });

  describe("external, main-repository, read-only, and coded error states", () => {
    it("retries a draft while permissions are stale but skips a clean read-only file", async () => {
      const data = { content: "disk", revision: "base" };
      mockReadFileReturn = { data, isLoading: false, error: null };
      const { rerender } = render(<CodeMirrorEditor {...defaultProps} />);
      mockViewDoc = "draft";
      act(() => baseEditorProps.mock.lastCall?.[0].onDocChange(Text.of([mockViewDoc])));
      mockReadFileReturn.data = { ...data, readonly: true };
      rerender(<CodeMirrorEditor {...defaultProps} onCloseSearch={() => {}} />);
      expect(baseEditorProps.mock.lastCall?.[0].readOnly).toBe(true);

      await act(async () => baseEditorProps.mock.lastCall?.[0].onSave());
      await waitFor(() =>
        expect(mockWrite).toHaveBeenCalledWith({
          data: expect.objectContaining({ content: "draft", expected_revision: "base" }),
        }),
      );
      await act(async () => baseEditorProps.mock.lastCall?.[0].onSave());
      expect(mockWrite).toHaveBeenCalledTimes(1);
    });

    it("renders external file banner, read-only mode, and disables workspace git/LSP for external files", () => {
      mockDebouncedSettings["editor_git_blame"] = "true";
      mockReadFileReturn = {
        data: {
          content: "external notes",
          revision: "rev-1",
          line_count: 1,
          large: false,
          resolved_path: "/repo/local_only/notes.md",
          origin: "main_repository",
          readonly: true,
          remapped: false,
        },
        isLoading: false,
        error: null,
      };
      render(<CodeMirrorEditor {...defaultProps} filePath="/repo/local_only/notes.md" />);

      expect(screen.getByText("Main repository")).toBeInTheDocument();
      expect(screen.getByText("Read-only")).toBeInTheDocument();
      expect(screen.getByText("/repo/local_only/notes.md")).toBeInTheDocument();
      expect(baseEditorProps).toHaveBeenCalledWith(expect.objectContaining({ readOnly: true }));
      expect(useLsp).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));
      expect(useGitGutter).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));
      expect(useGetBlame).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ query: expect.objectContaining({ enabled: false }) }),
      );
    });

    it("renders structured directory and binary error surfaces", () => {
      mockReadFileReturn = {
        data: undefined,
        isLoading: false,
        error: Object.assign(new Error("directory"), {
          isAxiosError: true,
          response: {
            data: {
              error: "Path is a directory",
              code: "EDITOR_PATH_IS_DIRECTORY",
              details: { resolved_path: "/repo/local_only" },
            },
          },
        }),
      };
      const { rerender } = render(
        <CodeMirrorEditor {...defaultProps} filePath="/repo/local_only" />,
      );
      expect(
        screen.getByText("This path points to a folder and cannot be opened in the text editor."),
      ).toBeInTheDocument();
      expect(screen.getByText("/repo/local_only")).toBeInTheDocument();

      mockReadFileReturn = {
        data: undefined,
        isLoading: false,
        error: Object.assign(new Error("binary"), {
          isAxiosError: true,
          response: {
            data: {
              error: "Binary file cannot be displayed as text",
              code: "EDITOR_BINARY_FILE",
              details: { resolved_path: "/tmp/archive.zip" },
            },
          },
        }),
      };
      rerender(<CodeMirrorEditor {...defaultProps} filePath="/tmp/archive.zip" />);
      expect(
        screen.getByText("This binary file cannot be opened in the text editor."),
      ).toBeInTheDocument();
      expect(screen.getByText("/tmp/archive.zip")).toBeInTheDocument();

      mockReadFileReturn = {
        data: undefined,
        isLoading: false,
        error: Object.assign(new Error("utf8"), {
          isAxiosError: true,
          response: {
            data: {
              error: "File is not valid UTF-8",
              code: "EDITOR_NON_UTF8_FILE",
              details: { resolved_path: "/tmp/latin1.csv" },
            },
          },
        }),
      };
      rerender(<CodeMirrorEditor {...defaultProps} filePath="/tmp/latin1.csv" />);
      expect(screen.getByText("File is not valid UTF-8")).toBeInTheDocument();
      expect(screen.getByText("/tmp/latin1.csv")).toBeInTheDocument();
    });

    it("shows the external read-only banner without an Edit anyway button for large read-only files", () => {
      mockReadFileReturn = {
        data: {
          content: "large read-only log",
          revision: "rev-large",
          line_count: 1,
          large: true,
          resolved_path: "/var/log/system.log",
          origin: "external",
          readonly: true,
          remapped: false,
        },
        isLoading: false,
        error: null,
      };
      render(<CodeMirrorEditor {...defaultProps} filePath="/var/log/system.log" />);

      expect(screen.getByText("Large file")).toBeInTheDocument();
      expect(screen.getByText("External file")).toBeInTheDocument();
      expect(screen.getByText("Read-only")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /edit anyway/i })).not.toBeInTheDocument();
    });
  });
});
