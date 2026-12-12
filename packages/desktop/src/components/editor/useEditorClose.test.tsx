import { act, renderHook } from "@/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useEditorStore } from "@/stores/editor-store";
import { useEditorClose } from "./useEditorClose";
import { registerSave } from "./editorSaveRegistry";

const store = useEditorStore.getState;
const paths = () => store().features[1].panes.main.tabs.map((tab) => tab.filePath);
const target = { featureId: 1, paneId: "main", filePath: "b" };

beforeEach(() => {
  useEditorStore.setState({ features: {} });
  for (const path of ["a", "b", "c", "d"]) {
    store().openFile(1, "main", path);
    if (path !== "a") store().setDirty(1, "main", path, true);
  }
});

describe("closing editor tabs", () => {
  it.each([
    ["all", () => true, ["b", "c", "d"], []],
    ["others", (path: string) => path !== "c", ["b", "d"], ["c"]],
    ["right", (path: string) => path > "b", ["c", "d"], ["a", "b"]],
  ] as const)(
    "confirms every dirty target for %s and cancels without losing earlier tabs",
    (_name, filter, dirty, kept) => {
      const { result } = renderHook(() => useEditorClose(1, "main"));
      act(() => result.current.closeMany(filter));
      act(() => result.current.handleDiscard());
      act(() => result.current.cancel());
      expect(paths()).toEqual(["a", "b", "c", "d"]);
      act(() => result.current.closeMany(filter));
      for (const path of dirty) {
        expect(result.current.pendingClose?.filePath).toBe(path);
        act(() => result.current.handleDiscard());
      }
      expect(paths()).toEqual(kept);
    },
  );

  it("cannot close through a missing handler, an unsuccessful write, or a stale result", async () => {
    const { result } = renderHook(() => useEditorClose(1, "main"));
    act(() => result.current.requestClose("b"));
    await act(() => result.current.handleSaveAndClose());
    expect(paths()).toContain("b");
    const gate = Promise.withResolvers<void>();
    const write = vi.fn().mockRejectedValueOnce(new Error("failure")).mockReturnValue(gate.promise);
    const remove = registerSave(target, write);
    await act(() => result.current.handleSaveAndClose());
    expect(paths()).toContain("b");
    let saving!: Promise<void>;
    act(() => {
      saving = result.current.handleSaveAndClose();
    });
    act(() => result.current.handleDiscard());
    expect(paths()).toContain("b");
    await act(async () => {
      gate.resolve();
      await saving;
    });
    expect(paths()).toContain("b");
    expect(result.current.pendingClose?.filePath).toBe("b");
    remove();
  });
});
