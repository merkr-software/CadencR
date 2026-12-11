import { fireEvent, screen } from "@testing-library/react";
import { render } from "@/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AgentStreamContextMenu from "./AgentStreamContextMenu";

const copyAs = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const useMessageBranchActions = vi.hoisted(() =>
  vi.fn(() => ({ canBranch: false, rewind: vi.fn(), fork: vi.fn() })),
);

vi.mock("@/lib/markdown-export", () => ({ copyAs }));
vi.mock("@/lib/email-export", () => ({
  rangeToEmailHtml: () => '<h2 style="color:rgb(80, 60, 180)">Selected heading</h2>',
}));
vi.mock("./use-message-branch-actions", () => ({
  useMessageBranchActions,
}));
const useIsTouchDevice = vi.hoisted(() => vi.fn(() => false));
vi.mock("@/hooks/useIsTouchDevice", () => ({ useIsTouchDevice }));
const copyToClipboard = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("@/lib/clipboard", () => ({ copyToClipboard }));

function select(element: Element): void {
  const range = document.createRange();
  range.selectNodeContents(element);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
}

describe("AgentStreamContextMenu", () => {
  beforeEach(() => {
    copyAs.mockClear();
    useMessageBranchActions.mockClear();
    useIsTouchDevice.mockReturnValue(false);
    window.getSelection()?.removeAllRanges();
  });

  it("copies a rendered selection as rich email HTML", async () => {
    const { user } = render(
      <AgentStreamContextMenu block={{ id: "text-1", type: "text", content: "# Source" }}>
        <h2>Selected heading</h2>
      </AgentStreamContextMenu>,
    );
    const heading = screen.getByRole("heading", { name: "Selected heading" });
    select(heading);

    fireEvent.mouseDown(heading, { button: 2 });
    fireEvent.contextMenu(heading);
    await user.click(await screen.findByRole("menuitem", { name: /Copy as/i }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Email$/i }));

    expect(copyAs).toHaveBeenCalledWith(
      "email",
      "Selected heading",
      expect.stringContaining("<h2"),
    );
  });

  it("keeps generated replies copy-only without running branching hooks", async () => {
    const { user } = render(
      <AgentStreamContextMenu
        block={{ id: "reply-1", type: "text", content: "Reply source" }}
        branchingEnabled={false}
      >
        <p>Rendered reply</p>
      </AgentStreamContextMenu>,
    );
    const reply = screen.getByText("Rendered reply");

    fireEvent.mouseDown(reply, { button: 2 });
    fireEvent.contextMenu(reply);

    expect(await screen.findByRole("menu")).toBeInTheDocument();
    expect(useMessageBranchActions).not.toHaveBeenCalled();
    await user.click(screen.getByRole("menuitem", { name: /Copy as/i }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Email$/i }));
    expect(copyAs).toHaveBeenCalledWith("email", "Reply source", expect.stringContaining("<h2"));
  });

  it("leaves touch long-press to native text selection", () => {
    useIsTouchDevice.mockReturnValue(true);
    render(
      <AgentStreamContextMenu block={{ id: "text-1", type: "text", content: "Body" }}>
        <p>Rendered body</p>
      </AgentStreamContextMenu>,
    );
    const body = screen.getByText("Rendered body");

    // An unhandled contextmenu (Android long-press) keeps its native default.
    expect(fireEvent.contextMenu(body)).toBe(true);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  function renderWithFileLink() {
    return render(
      <AgentStreamContextMenu block={{ id: "text-1", type: "text", content: "Body" }}>
        <p>
          See{" "}
          <a href="#" data-file-path="packages/desktop/src/a.ts" data-file-line="42">
            a.ts
          </a>
        </p>
        <p>Rendered body</p>
      </AgentStreamContextMenu>,
    );
  }

  it("leads with a right-clicked file link's path and copies it", async () => {
    const { user } = renderWithFileLink();
    const link = screen.getByRole("link", { name: "a.ts" });

    fireEvent.mouseDown(link, { button: 2 });
    fireEvent.contextMenu(link);

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual(
      expect.arrayContaining(["Copy path", "Copy path with line"]),
    );
    expect(items[0]).toHaveTextContent("Copy path");
    expect(screen.getByRole("group", { name: "File: packages/desktop/src/a.ts:42" })).toBeVisible();
    await user.click(screen.getByRole("menuitem", { name: "Copy path" }));
    expect(copyToClipboard).toHaveBeenCalledWith("packages/desktop/src/a.ts", "Path copied");
  });

  it("forgets the link when the menu next opens elsewhere without a right mousedown", async () => {
    const { user } = renderWithFileLink();
    fireEvent.mouseDown(screen.getByRole("link", { name: "a.ts" }), { button: 2 });
    fireEvent.contextMenu(screen.getByRole("link", { name: "a.ts" }));
    await screen.findByRole("menu");
    await user.keyboard("{Escape}");

    // macOS Ctrl+click, or the keyboard's menu key: no right mousedown first.
    fireEvent.contextMenu(screen.getByText("Rendered body"));

    expect(await screen.findByRole("menu")).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Copy path" })).toBeNull();
  });
});
