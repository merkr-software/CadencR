import { beforeEach, describe, expect, it, vi } from "vitest";
import { requestDiffFile, useDiffFileRequestStore } from "@/stores/view-request-store";
import { renderHook } from "@/test-utils";
import type { DiffMode } from "./useDiffData";
import { useDiffFileRequest } from "./useDiffFileRequest";
import type { DiffViewerNavigationState } from "./useDiffViewerNavigation";

const FEATURE = 7;
const selectPath = vi.fn();
const revealFile = vi.fn();
const navigation = {
  tree: { navigation: { selectPath } },
  revealFile,
} as unknown as DiffViewerNavigationState;

function mount(mode: DiffMode | null, files: readonly string[]) {
  return renderHook(
    (props: { files: readonly string[] }) =>
      useDiffFileRequest(FEATURE, mode, props.files, navigation),
    { initialProps: { files } },
  );
}

describe("useDiffFileRequest", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useDiffFileRequestStore.setState({ request: null });
  });

  it("waits for the diff to list the file, then opens it once", () => {
    requestDiffFile(FEATURE, "uncommitted", "src/a.ts");
    const { rerender } = mount("worktree", []);
    expect(revealFile).not.toHaveBeenCalled();
    rerender({ files: ["src/a.ts", "src/b.ts"] });
    expect(selectPath).toHaveBeenCalledExactlyOnceWith("src/a.ts");
    expect(revealFile).toHaveBeenCalledExactlyOnceWith("src/a.ts");
    rerender({ files: ["src/a.ts"] });
    expect(revealFile).toHaveBeenCalledTimes(1);
  });

  it("answers only the diff the file was asked in", () => {
    requestDiffFile(FEATURE, "vs-target", "src/a.ts");
    mount("worktree", ["src/a.ts"]);
    expect(revealFile).not.toHaveBeenCalled();
    mount("branch", ["src/a.ts"]);
    expect(revealFile).toHaveBeenCalledTimes(1);
  });

  it("leaves the request to the working copy when a commit is open", () => {
    requestDiffFile(FEATURE, "uncommitted", "src/a.ts");
    mount(null, ["src/a.ts"]);
    expect(revealFile).not.toHaveBeenCalled();
    mount("worktree", ["src/a.ts"]);
    expect(revealFile).toHaveBeenCalledTimes(1);
  });

  it("drops a request the user has moved on from", () => {
    vi.useFakeTimers();
    requestDiffFile(FEATURE, "uncommitted", "src/a.ts");
    vi.advanceTimersByTime(60_000);
    mount("worktree", ["src/a.ts"]);
    vi.useRealTimers();
    expect(revealFile).not.toHaveBeenCalled();
    expect(useDiffFileRequestStore.getState().request).toBeNull();
  });
});
