import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, act, createTestQueryClient } from "@/test-utils";
import { toast } from "@/lib/toast";
import { getReadFileQueryKey, resolveEditorPath } from "@/api/generated";
import { desktopBridge } from "@/lib/desktop-bridge";
import { useRevealInFileManager } from "./useFileTreeMutations";

vi.mock("@/lib/toast", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock("@/api/generated", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/generated")>();
  return {
    ...actual,
    resolveEditorPath: vi.fn(),
  };
});

vi.mock("@/lib/desktop-bridge", () => ({
  desktopBridge: {
    revealInFinder: vi.fn(),
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
});

function createWrapper(queryClient = createTestQueryClient()) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

describe("useRevealInFileManager", () => {
  it("resolves paths through the backend before calling revealInFinder", async () => {
    vi.mocked(resolveEditorPath).mockResolvedValue({
      resolved_path: "/repo/local_only/notes.md",
      is_dir: false,
      origin: "main_repository",
      readonly: false,
      remapped: false,
    });
    vi.mocked(desktopBridge.revealInFinder).mockResolvedValue(undefined);

    const { result } = renderHook(() => useRevealInFileManager(1, 2), {
      wrapper: createWrapper(),
    });
    await act(async () => {
      await result.current("local_only/notes.md");
    });

    expect(resolveEditorPath).toHaveBeenCalledWith({
      project_id: 1,
      feature_id: 2,
      file_path: "local_only/notes.md",
      allow_fallback: true,
    });
    expect(desktopBridge.revealInFinder).toHaveBeenCalledWith("/repo/local_only/notes.md");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("reuses cached resolved_path from the read-file query without an extra resolve request", async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(
      getReadFileQueryKey({ project_id: 1, feature_id: 2, file_path: "local_only/notes.md" }),
      {
        content: "hi",
        revision: "rev-1",
        line_count: 1,
        large: false,
        resolved_path: "/repo/local_only/notes.md",
        origin: "main_repository",
        readonly: false,
        remapped: false,
      },
    );
    vi.mocked(desktopBridge.revealInFinder).mockResolvedValue(undefined);

    const { result } = renderHook(() => useRevealInFileManager(1, 2), {
      wrapper: createWrapper(queryClient),
    });
    await act(async () => {
      await result.current("local_only/notes.md");
    });

    expect(resolveEditorPath).not.toHaveBeenCalled();
    expect(desktopBridge.revealInFinder).toHaveBeenCalledWith("/repo/local_only/notes.md");
  });

  it("reveals broken symlinks directly from details.resolved_path without extra requests", async () => {
    vi.mocked(resolveEditorPath).mockRejectedValue(
      Object.assign(new Error("Broken symbolic link"), {
        isAxiosError: true,
        response: {
          data: {
            error: "Broken symbolic link: /worktrees/wt-1/broken_link -> /missing",
            code: "EDITOR_BROKEN_SYMLINK",
            details: { resolved_path: "/worktrees/wt-1/broken_link" },
          },
        },
      }),
    );
    vi.mocked(desktopBridge.revealInFinder).mockResolvedValue(undefined);

    const { result } = renderHook(() => useRevealInFileManager(1, 2), {
      wrapper: createWrapper(),
    });
    await act(async () => {
      await result.current("broken_link");
    });

    expect(desktopBridge.revealInFinder).toHaveBeenCalledWith("/worktrees/wt-1/broken_link");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("falls back directly to an absolute path when resolve fails and shows an error toast if reveal also fails", async () => {
    vi.mocked(resolveEditorPath).mockRejectedValue(new Error("File not found: /tmp/missing.md"));
    vi.mocked(desktopBridge.revealInFinder).mockRejectedValue(new Error("ENOENT"));

    const { result } = renderHook(() => useRevealInFileManager(1, 2), {
      wrapper: createWrapper(),
    });
    await act(async () => {
      await result.current("/tmp/missing.md");
    });

    expect(desktopBridge.revealInFinder).toHaveBeenCalledWith("/tmp/missing.md");
    expect(toast.error).toHaveBeenCalledWith("File not found: /tmp/missing.md");
  });
});
