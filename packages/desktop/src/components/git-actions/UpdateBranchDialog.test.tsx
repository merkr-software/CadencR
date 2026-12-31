import { beforeEach, describe, expect, it, vi } from "vitest";
import { within } from "@testing-library/react";

import type { GitStatusSnapshot } from "@/api/generated";
import { render, screen } from "@/test-utils";

const mocks = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  isPending: false,
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/api/generated", () => ({
  useUpdateBranch: () => ({ mutateAsync: mocks.mutateAsync, isPending: mocks.isPending }),
}));

vi.mock("@/lib/toast", () => ({
  toast: {
    success: mocks.toastSuccess,
    warning: mocks.toastWarning,
    error: mocks.toastError,
  },
}));

import { useState, type ReactElement } from "react";
import { updateOutput } from "@/stores/gitRunOutputStores";
import UpdateBranchDialog from "./UpdateBranchDialog";
import { useUpdateSubmission } from "./useUpdateSubmission";

/** The dialog with its submission lifted above it, as the header mounts it. */
function UpdateHarness({
  snapshot: status,
  disabledReason,
  onOpenChange = vi.fn(),
}: {
  snapshot: GitStatusSnapshot;
  disabledReason: string | null;
  onOpenChange?: (open: boolean) => void;
}): ReactElement {
  const [open, setOpen] = useState(true);
  const submission = useUpdateSubmission({
    featureId: 42,
    open,
    onOpenChange: (next) => {
      onOpenChange(next);
      setOpen(next);
    },
  });
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        reopen
      </button>
      {open && (
        <UpdateBranchDialog
          featureId={42}
          open
          snapshot={status}
          disabledReason={disabledReason}
          submission={submission}
        />
      )}
    </>
  );
}

function snapshot(overrides: Partial<GitStatusSnapshot> = {}): GitStatusSnapshot {
  return {
    feature_id: 42,
    current_branch: "feature/update-ui",
    target_branch: "origin/main",
    uncommitted_count: 0,
    staged_count: 0,
    unstaged_count: 0,
    untracked_count: 0,
    ahead_of_remote: 0,
    behind_remote: 0,
    ahead_of_target: 4,
    behind_target: 7,
    target_resolved: true,
    conflict_count: 0,
    operation: null,
    has_remote: true,
    computed_at: 100,
    ...overrides,
  };
}

beforeEach(() => {
  updateOutput.useStore.setState({ byFeature: {} });
  mocks.toastError.mockReset();
  mocks.mutateAsync.mockReset();
  mocks.toastSuccess.mockReset();
  mocks.toastWarning.mockReset();
  mocks.isPending = false;
});

describe("UpdateBranchDialog", () => {
  it("shows exact target-to-current direction and ahead/behind counts", () => {
    render(<UpdateHarness snapshot={snapshot()} disabledReason={null} onOpenChange={vi.fn()} />);

    const dialog = screen.getByRole("dialog", { name: "Update current branch" });
    expect(within(dialog).getAllByText("origin/main")).toHaveLength(2);
    expect(within(dialog).getByText("feature/update-ui")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("updates")).toBeInTheDocument();
    expect(within(dialog).getByText("7")).toBeInTheDocument();
    expect(within(dialog).getByText("4")).toBeInTheDocument();
  });

  it("shows and submits the current branch upstream when it has incoming commits", async () => {
    mocks.mutateAsync.mockResolvedValueOnce({ outcome: "completed" });
    const { user } = render(
      <UpdateHarness
        snapshot={snapshot({
          current_branch: "main",
          target_branch: "main",
          ahead_of_remote: 1,
          behind_remote: 3,
          update_target_branch: "origin/main",
          ahead_of_update_target: 1,
          behind_update_target: 3,
          update_target_resolved: true,
        })}
        disabledReason={null}
        onOpenChange={vi.fn()}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "Update current branch" });
    expect(within(dialog).getAllByText("origin/main")).toHaveLength(2);
    expect(within(dialog).getByText("Behind upstream")).toBeInTheDocument();
    expect(within(dialog).getByText("Ahead of upstream")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Update branch" }));

    expect(mocks.toastSuccess).toHaveBeenCalledWith("Updated main from origin/main", {
      scope: { featureId: 42 },
    });
  });

  it("submits Rebase by default and the exact Merge strategy when selected", async () => {
    mocks.mutateAsync.mockResolvedValue({ outcome: "completed" });
    const onOpenChange = vi.fn();
    const { user } = render(
      <UpdateHarness snapshot={snapshot()} disabledReason={null} onOpenChange={onOpenChange} />,
    );

    await user.click(screen.getByRole("button", { name: "Update branch" }));
    expect(mocks.mutateAsync).toHaveBeenLastCalledWith({
      data: { feature_id: 42, strategy: "rebase" },
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);

    onOpenChange.mockClear();
    await user.click(screen.getByRole("button", { name: "reopen" }));
    await user.click(screen.getByRole("radio", { name: /Merge/ }));
    await user.click(screen.getByRole("button", { name: "Update branch" }));
    expect(mocks.mutateAsync).toHaveBeenLastCalledWith({
      data: { feature_id: 42, strategy: "merge" },
    });
  });

  it("closes after completion without changing Git status optimistically", async () => {
    mocks.mutateAsync.mockResolvedValueOnce({ outcome: "completed" });
    const onOpenChange = vi.fn();
    const { user } = render(
      <UpdateHarness snapshot={snapshot()} disabledReason={null} onOpenChange={onOpenChange} />,
    );

    await user.click(screen.getByRole("button", { name: "Update branch" }));

    expect(mocks.toastSuccess).toHaveBeenCalledWith("Updated feature/update-ui from origin/main", {
      scope: { featureId: 42 },
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("toasts an HTTP-first conflict without creating canonical recovery state", async () => {
    mocks.mutateAsync.mockResolvedValueOnce({
      outcome: "conflicts",
      conflict_files: ["src/a.ts", "src/b.ts"],
    });
    const onOpenChange = vi.fn();
    const { user } = render(
      <UpdateHarness snapshot={snapshot()} disabledReason={null} onOpenChange={onOpenChange} />,
    );

    await user.click(screen.getByRole("button", { name: "Update branch" }));

    expect(mocks.toastWarning).toHaveBeenCalledWith("Update paused for conflicts", {
      scope: { featureId: 42 },
      description: "src/a.ts, src/b.ts",
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("surfaces captured backend Git errors inside the dialog", async () => {
    mocks.mutateAsync.mockRejectedValueOnce({
      isAxiosError: true,
      response: { data: { error: "git rebase origin/main failed: protected branch" } },
    });
    const { user } = render(<UpdateHarness snapshot={snapshot()} disabledReason={null} />);

    await user.click(screen.getByRole("button", { name: "Update branch" }));

    expect(
      await screen.findByText(/git rebase origin\/main failed: protected branch/),
    ).toBeInTheDocument();
    expect(screen.getByText("Update failed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry update" })).toBeInTheDocument();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("shows a standing disabled reason and refuses to submit", async () => {
    const { user } = render(
      <UpdateHarness snapshot={snapshot()} disabledReason="Commit or stash your changes first." />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("Commit or stash");
    await user.click(screen.getByRole("button", { name: "Update branch" }));
    expect(mocks.mutateAsync).not.toHaveBeenCalled();
  });

  it("keeps the update running when the dialog is sent to the background", async () => {
    let finish: (value: unknown) => void = () => {};
    mocks.mutateAsync.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const onOpenChange = vi.fn();
    const { user } = render(
      <UpdateHarness snapshot={snapshot()} disabledReason={null} onOpenChange={onOpenChange} />,
    );

    await user.click(screen.getByRole("button", { name: "Update branch" }));
    expect(screen.getByText("Updating current branch")).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: /Rebase/ })).toBeNull();

    await user.click(screen.getByRole("button", { name: /run in background/i }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(screen.getByRole("button", { name: "reopen" }));
    expect(screen.getByText("Updating current branch")).toBeInTheDocument();
    await user.keyboard("{Escape}");

    finish({ outcome: "conflicts", conflict_files: ["src/a.ts"] });
    await vi.waitFor(() =>
      expect(mocks.toastWarning).toHaveBeenCalledWith("Update paused for conflicts", {
        scope: { featureId: 42 },
        description: "src/a.ts",
      }),
    );
    expect(updateOutput.useStore.getState().byFeature[42]).toBeUndefined();
  });

  it("reports a backgrounded failure with a way back to its output", async () => {
    let fail: (reason: unknown) => void = () => {};
    mocks.mutateAsync.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    const { user } = render(<UpdateHarness snapshot={snapshot()} disabledReason={null} />);

    await user.click(screen.getByRole("button", { name: "Update branch" }));
    await user.keyboard("{Escape}");
    fail(new Error("index.lock exists"));

    await vi.waitFor(() => expect(mocks.toastError).toHaveBeenCalledTimes(1));
    expect(mocks.toastError.mock.calls[0]?.[0]).toBe("Update failed");
    expect(updateOutput.useStore.getState().byFeature[42]?.status).toBe("error");
  });
});
