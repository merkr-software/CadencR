import { describe, it, expect, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import type { DeleteFeature } from "@/hooks/useFeatureRowMutations";
import { createMockApiFeature } from "@/test-fixtures";
import { render, screen } from "@/test-utils";
import { FeatureArchiveDialogs } from "./FeatureArchiveDialogs";

const { mockCloseActivity } = vi.hoisted(() => ({ mockCloseActivity: vi.fn() }));

vi.mock("@/api/generated", () => ({
  useListFeatureActivity: () => ({ data: [{ feature_id: 7, shell_count: 1 }] }),
}));
vi.mock("@/hooks/useCloseFeatureActivity", () => ({
  useCloseFeatureActivity: () => mockCloseActivity,
}));
vi.mock("@/components/ArchiveFeatureDialog", () => ({ ArchiveFeatureDialog: () => null }));

const feature = createMockApiFeature({ id: 7 });

describe("FeatureArchiveDialogs", () => {
  it("offers to close the running terminal of an empty conversation it deletes", async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn<DeleteFeature>();
    const onClose = vi.fn();
    render(
      <FeatureArchiveDialogs
        projectId={1}
        confirmFeatureId={7}
        confirmation={{
          action: "delete",
          feature,
          cleanup: {
            hasLiveWorktree: false,
            hasResidualWorktreeDirectory: false,
            showWorktreeRemoval: false,
            showBranchRemoval: false,
            externalWorktree: false,
            worktreeSharedWith: [],
          },
        }}
        onClose={onClose}
        onArchive={vi.fn()}
        onDelete={onDelete}
      />,
    );

    await user.click(screen.getByRole("checkbox", { name: /Kill terminals/ }));
    await user.click(screen.getByRole("button", { name: "Delete" }));

    expect(onDelete).toHaveBeenCalledWith(7, expect.any(Function));
    expect(onClose).toHaveBeenCalled();
    onDelete.mock.calls[0]?.[1]?.();
    expect(mockCloseActivity).toHaveBeenCalledWith(
      expect.objectContaining({ featureId: 7, shellCount: 1 }),
    );
  });
});
