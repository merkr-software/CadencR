import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@/test-utils";
import { useEditorStore } from "@/stores/editor-store";
import type { useSessionRefs } from "./WebSocketSessionFeatureBlockHooks";

const mocks = vi.hoisted(() => ({
  activateFeatureTab: vi.fn(),
  requestAutoReveal: vi.fn(),
  open: vi.fn(),
  kind: "codemirror",
  preview: vi.fn(),
  resolveEditorPath: vi.fn(),
}));

vi.mock("@/api/generated", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/generated")>();
  return {
    ...actual,
    resolveEditorPath: mocks.resolveEditorPath,
  };
});

vi.mock("@/lib/auto-layout/auto-layout-controller", () => ({
  requestAutoReveal: mocks.requestAutoReveal,
}));

vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn(), loading: vi.fn(), dismiss: vi.fn() } }));
vi.mock("@/stores/feature-layout-store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/stores/feature-layout-store")>();
  return { ...original, activateFeatureTab: mocks.activateFeatureTab };
});
vi.mock("@/hooks/useEditorBackend", () => ({ useEditorBackend: () => ({ kind: mocks.kind }) }));
vi.mock("@/hooks/useOpenEditorFile", () => ({ useOpenEditorFile: () => mocks.open }));
vi.mock("@/lib/open-document-preview", () => ({ openDocumentPreview: mocks.preview }));
import { useOpenDiffFileInEditor } from "./WebSocketSessionFeatureBlockLocalHooks";

const featureId = 45;
const refs = {
  editor: { current: { focusActiveEditor: vi.fn() } },
} as unknown as ReturnType<typeof useSessionRefs>;

function open() {
  return renderHook(
    () =>
      useOpenDiffFileInEditor({ featureId, layoutFeatureId: featureId, rootPath: "/repo", refs })
        .openInPlace,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.kind = "codemirror";
  mocks.open.mockImplementation(
    (_path: string, _line?: number, _column?: number, reveal?: () => void) => reveal?.(),
  );
  useEditorStore.setState({ features: {} });
});
describe("diff file navigation", () => {
  it("sends relative paths and exact positions through the selected editor", () => {
    const { result } = open();
    act(() => result.current("/repo/src/main.ts", 42, 7));
    expect(mocks.open).toHaveBeenCalledWith("src/main.ts", 42, 7, expect.any(Function));
    expect(mocks.activateFeatureTab).toHaveBeenCalledWith(featureId, "editor");
  });
  it("keeps binary document preview for external editors", () => {
    mocks.kind = "plugin";
    const { result } = open();
    act(() => result.current("/repo/docs/report.pdf"));
    expect(mocks.preview).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: "docs/report.pdf" }),
    );
    expect(mocks.open).not.toHaveBeenCalled();
  });
});

describe("useOpenDiffFileInEditor beside the agent", () => {
  function openBesideAgent(outcome: string) {
    mocks.requestAutoReveal.mockReturnValue(outcome);
    const store = useEditorStore.getState();
    store.initFeature(featureId);
    return renderHook(
      () =>
        useOpenDiffFileInEditor({ featureId, layoutFeatureId: featureId, rootPath: "/repo", refs })
          .openBesideAgent,
    );
  }

  it("splits the editor in and tucks its tree away", () => {
    const { result } = openBesideAgent("split");
    act(() => result.current("/repo/src/a.ts", 3));
    expect(mocks.requestAutoReveal).toHaveBeenCalledWith(featureId, "editor", "user-link", "agent");
    expect(mocks.activateFeatureTab).not.toHaveBeenCalled();
    expect(useEditorStore.getState().features[featureId]).toMatchObject({
      sidebarVisible: false,
      sidebarAutoHidden: true,
    });
  });

  it("leaves a tree the user reopened alone once the editor is already showing", () => {
    const { result } = openBesideAgent("noop");
    act(() => result.current("/repo/src/a.ts"));
    expect(useEditorStore.getState().features[featureId].sidebarVisible).toBe(true);
  });

  it("switches tabs in place when auto layout declines", () => {
    const { result } = openBesideAgent("declined");
    act(() => result.current("/repo/src/a.ts"));
    expect(mocks.activateFeatureTab).toHaveBeenCalledWith(featureId, "editor");
    expect(useEditorStore.getState().features[featureId].sidebarVisible).toBe(true);
  });
});

describe("single-shot navigation path resolution", () => {
  const projectId = 12;

  function renderWithProject() {
    mocks.requestAutoReveal.mockReturnValue("split");
    return renderHook(() =>
      useOpenDiffFileInEditor({
        projectId,
        featureId,
        layoutFeatureId: featureId,
        rootPath: "/worktrees/wt",
        refs,
      }),
    );
  }

  it("opens remapped main-repository links on their canonical resolved_path", async () => {
    mocks.resolveEditorPath.mockResolvedValue({
      resolved_path: "/main-repo/main_only/brief.md",
      is_dir: false,
      origin: "main_repository",
      readonly: false,
      remapped: true,
    });
    const { result } = renderWithProject();
    await act(async () => {
      result.current.openBesideAgent("main_only/brief.md", 10, 2);
      await Promise.resolve();
    });
    expect(mocks.resolveEditorPath).toHaveBeenCalledWith({
      project_id: projectId,
      feature_id: featureId,
      file_path: "main_only/brief.md",
      allow_fallback: true,
    });
    expect(mocks.open).toHaveBeenCalledWith(
      "/main-repo/main_only/brief.md",
      10,
      2,
      expect.any(Function),
      { outsideWorkspace: true },
    );
  });

  it("normalizes remapped workspace paths back to workspace-relative paths", async () => {
    mocks.resolveEditorPath.mockResolvedValue({
      resolved_path: "/worktrees/wt/src/app.ts",
      is_dir: false,
      origin: "workspace",
      readonly: false,
      remapped: true,
    });
    const { result } = renderWithProject();
    await act(async () => {
      result.current.openBesideAgent("/worktrees/deleted-wt/src/app.ts", 5);
      await Promise.resolve();
    });
    expect(mocks.open).toHaveBeenCalledWith("src/app.ts", 5, undefined, expect.any(Function));
  });

  it("preserves workspace symlink paths and marks them outsideWorkspace when pointing outside the worktree", async () => {
    mocks.resolveEditorPath.mockResolvedValue({
      resolved_path: "/main-repo/local_only/notes.md",
      is_dir: false,
      origin: "main_repository",
      readonly: false,
      remapped: false,
    });
    const { result } = renderWithProject();
    await act(async () => {
      result.current.openBesideAgent("local_only/notes.md");
      await Promise.resolve();
    });
    expect(mocks.open).toHaveBeenCalledWith(
      "local_only/notes.md",
      undefined,
      undefined,
      expect.any(Function),
      { outsideWorkspace: true },
    );
  });

  it("marks external disk paths as outsideWorkspace even when resolve fails", async () => {
    mocks.resolveEditorPath.mockRejectedValue(new Error("Not found"));
    const { result } = renderWithProject();
    await act(async () => {
      result.current.openInPlace("/tmp/outside.md");
      await Promise.resolve();
    });
    expect(mocks.open).toHaveBeenCalledWith(
      "/tmp/outside.md",
      undefined,
      undefined,
      expect.any(Function),
      { outsideWorkspace: true },
    );
  });

  it("routes remapped document links to Preview on the canonical path", async () => {
    mocks.resolveEditorPath.mockResolvedValue({
      resolved_path: "/main-repo/main_only/report.pdf",
      is_dir: false,
      origin: "main_repository",
      readonly: false,
      remapped: true,
    });
    const { result } = renderWithProject();
    await act(async () => {
      result.current.openBesideAgent("main_only/report.pdf");
      await Promise.resolve();
    });
    expect(mocks.preview).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: "/main-repo/main_only/report.pdf" }),
    );
    expect(mocks.open).not.toHaveBeenCalled();
  });

  it("falls back to the normalized path when resolve fails so the editor surfaces structured errors", async () => {
    mocks.resolveEditorPath.mockRejectedValue(new Error("Not found"));
    const { result } = renderWithProject();
    await act(async () => {
      result.current.openInPlace("missing/file.ts");
      await Promise.resolve();
    });
    expect(mocks.open).toHaveBeenCalledWith(
      "missing/file.ts",
      undefined,
      undefined,
      expect.any(Function),
    );
  });
});
