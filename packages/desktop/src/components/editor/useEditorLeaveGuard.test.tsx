import { createRef } from "react";
import { act, renderHook } from "@/test-utils";
import { beforeEach, expect, it, vi } from "vitest";
import { useEditorStore } from "@/stores/editor-store";
import { useFeatureLayoutStore } from "@/stores/feature-layout-store";
import { ROOT_LEAF_ID } from "@/stores/feature-layout-schema";
import type { FeatureEditorTabHandle } from "./FeatureEditorTab";
import { useEditorLeaveGuard } from "./useEditorLeaveGuard";
import { requestTabChange } from "./editor-leave";
import { registerSave } from "./editorSaveRegistry";

const store = useEditorStore.getState;
const target = { featureId: 1, paneId: "main", filePath: "a.txt" };
beforeEach(() => {
  useEditorStore.setState({ features: {} });
  store().openFile(1, "main", "a.txt");
  store().setDirty(1, "main", "a.txt", true);
  useFeatureLayoutStore.setState({ features: {} });
  useFeatureLayoutStore.getState().setPaneActiveTab(10, ROOT_LEAF_ID, "editor");
});

it("keeps the original switch pending through cancellation, missing handlers and edits during save", async () => {
  const ref = createRef<FeatureEditorTabHandle>();
  const focus = { focusActiveEditor: vi.fn() };
  const proceed = vi.fn();
  const { result } = renderHook(() =>
    useEditorLeaveGuard(ref, 1, 10, store().features[1].panes, focus),
  );
  act(() => requestTabChange(10, "git", proceed));
  expect(result.current.open).toBe(true);
  await act(() => result.current.saveAndSwitch());
  expect(proceed).not.toHaveBeenCalled();
  const gate = Promise.withResolvers<void>();
  const save = vi.fn().mockResolvedValueOnce(false).mockReturnValueOnce(gate.promise);
  const remove = registerSave(target, save);
  await act(() => result.current.saveAndSwitch());
  expect(proceed).not.toHaveBeenCalled();
  let pending!: Promise<void>;
  act(() => {
    pending = result.current.saveAndSwitch();
  });
  act(() => result.current.switchWithoutSaving());
  expect(proceed).not.toHaveBeenCalled();
  store().setDirty(1, "main", "a.txt", false);
  const newPath = store().openUntitledBuffer(1, "main");
  await act(async () => {
    gate.resolve();
    await pending;
  });
  expect(result.current.open).toBe(true);
  expect(proceed).not.toHaveBeenCalled();
  act(() => result.current.cancel());
  expect(proceed).not.toHaveBeenCalled();
  act(() => ref.current?.requestLeave(proceed));
  act(() => result.current.switchWithoutSaving());
  expect(proceed).toHaveBeenCalledOnce();
  expect(store().features[1].panes.main.activeFilePath).toBe(newPath);
  remove();
});
