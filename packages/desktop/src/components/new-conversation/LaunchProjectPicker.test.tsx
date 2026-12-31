import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProvisionalConversation } from "@/hooks/useProvisionalConversation";
import { render, screen } from "@/test-utils";
import { LaunchProjectPicker } from "./LaunchProjectPicker";

const mocks = vi.hoisted(() => ({ change: vi.fn(), add: vi.fn(), focus: vi.fn() }));
vi.mock("@/components/ProjectBadge", () => ({ ProjectBadge: () => null }));
vi.mock("@/components/composer/ComposerContext", () => ({
  useComposerEditorFocus: () => mocks.focus,
}));
vi.mock("@/hooks/useAddProject", () => ({
  useAddProject: () => ({ add: mocks.add, isAdding: false, dialog: null }),
}));
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useListProjects: () => ({
    data: [
      { id: 1, name: "cadencr" },
      { id: 2, name: "site-client" },
    ],
  }),
}));

const conversation = (over: Partial<ProvisionalConversation> = {}): ProvisionalConversation => ({
  projectId: 1,
  isChanging: false,
  hasMoved: false,
  isPane: false,
  changeProject: mocks.change,
  ...over,
});

beforeEach(() => vi.clearAllMocks());

describe("LaunchProjectPicker", () => {
  it("shows the project, and hands over the one picked", async () => {
    const { user } = render(<LaunchProjectPicker conversation={conversation()} />);
    await user.click(screen.getByRole("button", { name: "Project: cadencr" }));
    await user.type(screen.getByPlaceholderText("Search projects…"), "site");
    await user.keyboard("{Enter}");
    expect(mocks.change).toHaveBeenCalledExactlyOnceWith(2);
    // The draft is where the user was.
    expect(mocks.focus).toHaveBeenCalled();
  });

  it("offers to add a project from the list", async () => {
    const { user } = render(<LaunchProjectPicker conversation={conversation()} />);
    await user.click(screen.getByRole("button", { name: "Project: cadencr" }));
    await user.click(screen.getByRole("button", { name: "Add a project…" }));
    expect(mocks.add).toHaveBeenCalledOnce();
    expect(mocks.change).not.toHaveBeenCalled();
  });

  it("waits while the project is changing", () => {
    render(<LaunchProjectPicker conversation={conversation({ isChanging: true })} />);
    const trigger = screen.getByRole("button", { name: "Project: cadencr" });
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveAttribute("aria-busy", "true");
  });
});
