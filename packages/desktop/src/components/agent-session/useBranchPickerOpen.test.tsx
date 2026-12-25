import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ComposerContextProvider,
  type ComposerContextValue,
} from "@/components/composer/ComposerContext";
import { fireEvent, render, screen, waitFor } from "@/test-utils";
import { WorktreeButtonGroup } from "./WorktreePopover";

const layout = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => layout.phone }));
vi.mock("@/api/generated", () => ({
  useListBranches: () => ({
    data: [{ name: "feat/x", is_local: true }],
    isLoading: false,
    isError: false,
    error: null,
  }),
}));

const context = {
  editor: { focus: () => screen.getByRole("textbox", { name: "prompt" }).focus() },
} as ComposerContextValue;

function line(): ReactElement {
  return (
    <ComposerContextProvider value={context}>
      <section data-virtual-skill-wizard>
        <button aria-expanded="true">Hide full description</button>
      </section>
      <WorktreeButtonGroup
        projectId={1}
        defaultBranch="main"
        projectPath="/repo"
        mode="from_branch_worktree"
        onModeChange={vi.fn()}
        selectedBranch={null}
        onSelectedBranchChange={vi.fn()}
        variant="manifest"
      />
      <textarea aria-label="prompt" />
      <input aria-label="elsewhere" />
    </ComposerContextProvider>
  );
}

function pressShortcut(): void {
  const target = document.activeElement ?? document.body;
  fireEvent.keyDown(target, { key: "D", code: "KeyD", metaKey: true, shiftKey: true });
}

const branchToken = (): HTMLElement => screen.getByRole("button", { name: "Base branch: main" });
const prompt = (): HTMLElement => screen.getByRole("textbox", { name: "prompt" });
const listClosed = (): Promise<void> =>
  waitFor(() => expect(screen.queryByPlaceholderText("Search branches…")).toBeNull());

describe("useBranchPickerOpen", () => {
  afterEach(() => {
    layout.phone = false;
  });

  it.each([
    ["a pick", "x{Enter}"],
    ["Esc", "{Escape}"],
  ])("returns to the prompt after %s when the shortcut opened the list", async (_, keys) => {
    const { user } = render(line());
    prompt().focus();
    pressShortcut();
    expect(await screen.findByPlaceholderText("Search branches…")).toHaveFocus();
    await user.keyboard(keys);
    await listClosed();
    expect(prompt()).toHaveFocus();
  });

  it("leaves the focus where the user pressed outside the list", async () => {
    const { user } = render(line());
    prompt().focus();
    pressShortcut();
    await screen.findByPlaceholderText("Search branches…");
    await user.click(screen.getByRole("textbox", { name: "elsewhere" }));
    await listClosed();
    expect(screen.getByRole("textbox", { name: "elsewhere" })).toHaveFocus();
  });

  it("closes on a second press and returns to the prompt, however the list was opened", async () => {
    const { user } = render(line());
    prompt().focus();
    pressShortcut();
    await screen.findByPlaceholderText("Search branches…");
    pressShortcut();
    await listClosed();
    expect(prompt()).toHaveFocus();

    await user.click(branchToken());
    await screen.findByPlaceholderText("Search branches…");
    pressShortcut();
    await listClosed();
    expect(prompt()).toHaveFocus();
  });

  it("stays shut while a skill wizard has the focus", () => {
    render(line());
    screen.getByRole("button", { name: "Hide full description" }).focus();
    pressShortcut();
    expect(screen.queryByPlaceholderText("Search branches…")).toBeNull();
  });

  it("returns to the prompt from the phone layout's sheet, for that visit only", async () => {
    layout.phone = true;
    const { user, rerender } = render(line());
    prompt().focus();
    pressShortcut();
    await screen.findByPlaceholderText("Search branches…");
    await user.keyboard("{Escape}");
    await listClosed();
    expect(prompt()).toHaveFocus();

    // The window is widened: a clicked list goes back to its trigger.
    layout.phone = false;
    rerender(line());
    await user.click(branchToken());
    await user.keyboard("{Escape}");
    await listClosed();
    expect(branchToken()).toHaveFocus();
  });

  it("returns to the trigger when a click opened the list", async () => {
    const { user } = render(line());
    prompt().focus();
    await user.click(branchToken());
    expect(await screen.findByPlaceholderText("Search branches…")).toHaveFocus();
    await user.keyboard("{Escape}");
    await listClosed();
    expect(branchToken()).toHaveFocus();
  });
});
