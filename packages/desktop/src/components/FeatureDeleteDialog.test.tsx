import { describe, it, expect, beforeEach, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { createMockApiFeature } from "@/test-fixtures";
import { render, screen } from "@/test-utils";
import { useBrowserStore } from "@/stores/browser-store";
import type { DeleteFeature } from "@/hooks/useFeatureRowMutations";
import { FeatureDeleteDialog } from "./FeatureDeleteDialog";

const { mockCloseActivity, mockListFeatureActivity } = vi.hoisted(() => ({
  mockCloseActivity: vi.fn(),
  mockListFeatureActivity: vi.fn(),
}));

vi.mock("@/api/generated", () => ({ useListFeatureActivity: mockListFeatureActivity }));
vi.mock("@/hooks/useCloseFeatureActivity", () => ({
  useCloseFeatureActivity: () => mockCloseActivity,
}));

const feature = createMockApiFeature({ id: 7 });

function renderDialog(initialFocus?: "cancel" | "delete") {
  const onDelete = vi.fn<DeleteFeature>();
  const onOpenChange = vi.fn();
  render(
    <FeatureDeleteDialog
      open
      feature={feature}
      initialFocus={initialFocus}
      onOpenChange={onOpenChange}
      onDelete={onDelete}
    />,
  );
  return { onDelete, onOpenChange };
}

function withRunningShells(count: number): void {
  mockListFeatureActivity.mockReturnValue({
    data: [{ feature_id: feature.id, shell_count: count }],
  });
}

describe("FeatureDeleteDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListFeatureActivity.mockReturnValue({ data: [] });
    useBrowserStore.setState({ countsByScope: {} });
  });

  it("deletes without offering to close anything when nothing is running", async () => {
    const user = userEvent.setup();
    const { onDelete } = renderDialog();

    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /delete/i }));

    expect(onDelete).toHaveBeenCalledWith(7, undefined);
  });

  it("closes running terminals, picked with T, only once the conversation is deleted", async () => {
    withRunningShells(1);
    const user = userEvent.setup();
    const { onDelete } = renderDialog();

    expect(screen.getByText(/Stop the 1 running shell\b/i)).toBeInTheDocument();
    await user.keyboard("t");
    await user.click(screen.getByRole("button", { name: /delete/i }));

    expect(onDelete).toHaveBeenCalledWith(7, expect.any(Function));
    expect(mockCloseActivity).not.toHaveBeenCalled();
    onDelete.mock.calls[0]?.[1]?.();
    expect(mockCloseActivity).toHaveBeenCalledWith({
      projectId: 1,
      featureId: 7,
      shellCount: 1,
      browserCount: 0,
      downloadCount: 0,
    });
  });

  it("offers to close browser tabs along with the terminals", async () => {
    withRunningShells(1);
    useBrowserStore.setState({ countsByScope: { [feature.id]: 2 } });
    const user = userEvent.setup();
    const { onDelete } = renderDialog();

    await user.click(screen.getByRole("checkbox", { name: /Close terminals & browsers/ }));
    await user.click(screen.getByRole("button", { name: /delete/i }));
    onDelete.mock.calls[0]?.[1]?.();

    expect(mockCloseActivity).toHaveBeenCalledWith(
      expect.objectContaining({ shellCount: 1, browserCount: 2 }),
    );
  });

  it("leaves the activity running when the option is unchecked", async () => {
    withRunningShells(1);
    const user = userEvent.setup();
    const { onDelete } = renderDialog();

    await user.click(screen.getByRole("button", { name: /delete/i }));

    expect(onDelete).toHaveBeenCalledWith(7, undefined);
  });

  it("opens on Cancel, where Enter does not delete", async () => {
    withRunningShells(1);
    const user = userEvent.setup();
    const { onDelete, onOpenChange } = renderDialog();

    expect(screen.getByRole("button", { name: /cancel/i })).toHaveFocus();
    await user.keyboard("{Enter}");

    expect(onDelete).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("deletes on ⌘+Enter even though it opens on Cancel", async () => {
    const user = userEvent.setup();
    const { onDelete, onOpenChange } = renderDialog();
    const deleteButton = screen.getByRole("button", { name: /delete/i });
    expect(deleteButton.querySelector("[data-kbd-hint]")).toBeInTheDocument();

    await user.keyboard("{Meta>}{Enter}{/Meta}");

    expect(onDelete).toHaveBeenCalledExactlyOnceWith(7, undefined);
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("does not delete on Enter from the option", async () => {
    withRunningShells(1);
    const user = userEvent.setup();
    const { onDelete } = renderDialog();

    await user.click(screen.getByRole("checkbox"));
    await user.keyboard("{Enter}");

    expect(onDelete).not.toHaveBeenCalled();
  });

  it("deletes once on Enter when opened on Delete", async () => {
    const user = userEvent.setup();
    const { onDelete } = renderDialog("delete");

    expect(screen.getByRole("button", { name: /delete/i })).toHaveFocus();
    await user.keyboard("{Enter}");

    expect(onDelete).toHaveBeenCalledTimes(1);
  });
});
