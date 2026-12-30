import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@/test-utils";
import { PhoneConversationActions } from "./PhoneConversationActions";

const mocks = vi.hoisted(() => ({
  feature: { id: 4, status: "active", is_pinned: false } as Record<string, unknown> | undefined,
  togglePin: vi.fn(),
  unarchive: vi.fn(),
  run: vi.fn(() => true),
  pendingKey: null as string | null,
}));
vi.mock("@/api/generated", async (original) => ({
  ...(await original<object>()),
  useGetFeature: () => ({ data: mocks.feature }),
  getUpdateFeaturePinnedMutationKey: () => ["pin"],
  getUpdateFeatureStatusMutationKey: () => ["status"],
}));
vi.mock("@/hooks/useFeatureRowMutations", () => ({
  useFeatureRowMutations: () => ({ togglePin: mocks.togglePin, unarchive: mocks.unarchive }),
}));
vi.mock("@/hooks/query-activity", () => ({
  useFeatureWritePending: (mutationKey: readonly string[], featureId: number) =>
    mutationKey[0] === mocks.pendingKey && featureId === 4,
}));
vi.mock("@/lib/command-palette/shortcut-actions", () => ({ runShortcutAction: mocks.run }));

function mount() {
  const onHandOff = vi.fn();
  const view = render(
    <PhoneConversationActions featureId={4} projectId={1} onHandOff={onHandOff} />,
  );
  return { ...view, onHandOff };
}

describe("PhoneConversationActions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.feature = { id: 4, status: "active", is_pinned: false };
    mocks.pendingKey = null;
  });

  it("pins, and closes the sheet before the archive dialog opens", async () => {
    const { user, onHandOff } = mount();
    await user.click(screen.getByRole("button", { name: "Pin" }));
    expect(mocks.togglePin).toHaveBeenCalledWith(4, true);
    expect(onHandOff).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Archive…" }));
    expect(mocks.run).toHaveBeenCalledWith("delete-feature");
    expect(onHandOff.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.run.mock.invocationCallOrder[0]!,
    );
  });

  it("shows the pin as under way until the backend answers", () => {
    mocks.feature = { id: 4, status: "active", is_pinned: true };
    mocks.pendingKey = "pin";
    mount();
    expect(screen.getByRole("button", { name: "Unpin" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Archive…" })).toBeEnabled();
  });

  it("offers Unarchive and Delete on an archived conversation", async () => {
    mocks.feature = { id: 4, status: "archived", is_pinned: false };
    const { user } = mount();
    expect(screen.queryByRole("button", { name: "Pin" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Unarchive" }));
    expect(mocks.unarchive).toHaveBeenCalledWith(4);
    await user.click(screen.getByRole("button", { name: "Delete…" }));
    expect(mocks.run).toHaveBeenCalledWith("delete-feature");
  });
});
