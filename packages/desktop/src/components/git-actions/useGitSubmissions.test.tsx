import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

const captured = vi.hoisted(() => new Map<string, (open: boolean) => void>());

function stubSubmission(name: string) {
  return ({ onOpenChange }: { onOpenChange: (open: boolean) => void }) => {
    captured.set(name, onOpenChange);
    return { outcome: null, submitting: false, submit: vi.fn(), onDialogOpenChange: onOpenChange };
  };
}

vi.mock("./useCommitSubmission", () => ({ useCommitSubmission: stubSubmission("commit") }));
vi.mock("./usePushSubmission", () => ({ usePushSubmission: stubSubmission("push") }));
vi.mock("./useMergeSubmission", () => ({ useMergeSubmission: stubSubmission("merge") }));
vi.mock("./useUpdateSubmission", () => ({ useUpdateSubmission: stubSubmission("update") }));

import { useGitSubmissions } from "./useGitSubmissions";

describe("useGitSubmissions", () => {
  it("lets each run open its own dialog, as a failure toast's View output does", () => {
    const setActiveDialog = vi.fn();
    renderHook(() => useGitSubmissions(42, null, setActiveDialog, null));

    for (const action of ["commit", "push", "merge", "update"] as const) {
      captured.get(action)?.(true);
      expect(setActiveDialog).toHaveBeenLastCalledWith(action);
      captured.get(action)?.(false);
      expect(setActiveDialog).toHaveBeenLastCalledWith(null);
    }
  });
});
