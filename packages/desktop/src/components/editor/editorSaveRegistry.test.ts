import { describe, expect, it, vi } from "vitest";
import { registerSave, saveAll, saveFile } from "./editorSaveRegistry";

const first = { featureId: 1, paneId: "main", filePath: "a.txt" };
const second = { ...first, featureId: 2 };

describe("editor save registry", () => {
  it("isolates features and ignores stale cleanup for the same path", async () => {
    const removeOld = registerSave(first, vi.fn());
    const one = vi.fn().mockResolvedValue(undefined);
    const two = vi.fn().mockResolvedValue(undefined);
    const removeOne = registerSave(first, one);
    const removeTwo = registerSave(second, two);
    removeOld();
    await saveFile(first);
    expect(one).toHaveBeenCalledOnce();
    expect(two).not.toHaveBeenCalled();
    removeOne();
    await expect(saveFile(first)).rejects.toThrow("unsaved changes");
    await saveFile(second);
    expect(two).toHaveBeenCalledOnce();
    removeTwo();
  });

  it("stops the batch before presenting any further dialog on cancel or failure", async () => {
    const gate = Promise.withResolvers<false>();
    const one = vi
      .fn()
      .mockReturnValueOnce(gate.promise)
      .mockRejectedValueOnce(new Error("disk full"));
    const two = vi.fn();
    const removeOne = registerSave(first, one);
    const removeTwo = registerSave(second, two);
    const saving = saveAll([first, second]);
    expect(two).not.toHaveBeenCalled();
    gate.resolve(false);
    await expect(saving).resolves.toBe(false);
    await expect(saveAll([first, second])).rejects.toThrow("disk full");
    expect(two).not.toHaveBeenCalled();
    removeOne();
    removeTwo();
  });
});
