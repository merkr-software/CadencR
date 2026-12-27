import { beforeEach, describe, it, expect, vi } from "vitest";
import { screen, within } from "@/test-utils";
import type { SlashCommand } from "@/lib/slash-command";
import { renderWithQueries, emptyWorkspaceSettings } from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";
import { commandRows } from "./composer/picker/command-rows";
import { SlashCommandPopover } from "./SlashCommandPopover";

const render = renderWithQueries(emptyWorkspaceSettings);
beforeEach(rejectApiRequests);

const COMMIT: SlashCommand = { name: "commit", description: "Commit changes", kind: "command" };
const DOCX: SlashCommand = {
  name: "anthropic-skills:docx",
  description: "Word documents",
  kind: "skill",
  argumentHint: "[file]",
};
const REVIEW: SlashCommand = {
  name: "cadencr:review",
  description: "Review this worktree",
  kind: "cadencr",
};

function popover(
  commands: SlashCommand[],
  props: Partial<React.ComponentProps<typeof SlashCommandPopover>> = {},
) {
  const query = props.query ?? "";
  return (
    <SlashCommandPopover
      listId="cmds"
      query={query}
      items={commandRows(commands, query, [])}
      selectedIndex={0}
      onSelect={vi.fn()}
      isLoading={false}
      {...props}
    />
  );
}

describe("SlashCommandPopover", () => {
  it("groups commands by what they are, with listbox semantics", () => {
    render(popover([COMMIT, DOCX, REVIEW], { selectedIndex: 1 }));
    expect(screen.getByRole("listbox", { name: "Commands" })).toBeInTheDocument();
    const groups = screen.getAllByRole("group");
    expect(groups.map((group) => group.getAttribute("aria-labelledby"))).not.toContain(null);
    expect(within(screen.getByRole("group", { name: "Cadencr" })).getByText("review")).toBeTruthy();
    expect(within(screen.getByRole("group", { name: "Skills" })).getByText("docx")).toBeTruthy();
    expect(
      within(screen.getByRole("group", { name: "Commands" })).getByText("commit"),
    ).toBeTruthy();
    const options = screen.getAllByRole("option");
    expect(options.map((option) => option.id)).toEqual(["cmds-opt-0", "cmds-opt-1", "cmds-opt-2"]);
    expect(options[1]).toHaveAttribute("aria-selected", "true");
  });

  it("names a command without its Cadencr prefix, and keeps other namespaces readable", () => {
    render(popover([REVIEW, DOCX]));
    expect(screen.queryByText(/cadencr:/, { selector: "[role=option] *" })).toBeNull();
    expect(screen.getByText("anthropic-skills")).toHaveClass("composer-picker-meta");
  });

  it("is one list while searching, each row ending with its group", () => {
    render(popover([DOCX, COMMIT, REVIEW], { query: "e" }));
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "reviewReview this worktreeCadencr",
      "docxanthropic-skillsWord documentsSkills",
      "commitCommit changesCommands",
    ]);
  });

  it("keeps a row's description in place when it is selected, and details it beside the list", () => {
    const { container, rerender } = render(popover([DOCX], { selectedIndex: -1 }));
    const row = screen.getByRole("option");
    const before = row.innerHTML;
    const detail = container.querySelector(".composer-picker-detail");
    expect(detail).toBeEmptyDOMElement();

    rerender(popover([DOCX]));
    expect(row.innerHTML).toBe(before);
    expect(detail).toHaveTextContent("/anthropic-skills:docx [file]Word documents");
  });

  it("shows a discovery error above the commands that remain usable", () => {
    render(popover([REVIEW], { error: "Provider commands could not be loaded: timed out" }));
    expect(screen.getByRole("alert")).toHaveTextContent("timed out");
    expect(screen.getByRole("option")).toBeInTheDocument();
  });

  it("shows the error instead of 'no match' when nothing is left", () => {
    render(popover([], { query: "x", error: "rejected" }));
    expect(screen.getByRole("alert")).toHaveTextContent("rejected");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("applies viewport-aware maxHeight", () => {
    const { container } = render(popover([COMMIT], { maxHeight: 180 }));
    expect(container.querySelector(".glass-surface")).toHaveStyle({ maxHeight: "180px" });
  });

  it("writes the trigger in the detail and in 'no match'", () => {
    const { container, rerender } = render(popover([DOCX], { triggerChar: "$" }));
    expect(container.querySelector(".composer-picker-detail")).toHaveTextContent(
      "$anthropic-skills:docx",
    );
    rerender(popover([], { triggerChar: "$", query: "zz" }));
    expect(screen.getByRole("status")).toHaveTextContent("No command matches “$zz”");
  });

  it("shows loading state", () => {
    render(popover([], { isLoading: true }));
    expect(screen.getByText(/loading commands/i)).toBeInTheDocument();
  });

  it("hands the row over on click", async () => {
    const onSelect = vi.fn();
    const { user } = render(popover([COMMIT], { onSelect }));
    await user.pointer({ keys: "[MouseLeft>]", target: screen.getByRole("option") });
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ command: COMMIT }));
  });

  it("says why a Cadencr skill is off, and keeps a standalone one usable", () => {
    const side = { ...REVIEW, name: "cadencr:side", standalone: true };
    render(popover([REVIEW, side], { cadencrDisabled: true }));
    const [review, sideRow] = screen.getAllByRole("option");
    expect(review).toHaveAttribute("aria-disabled", "true");
    expect(review).toHaveTextContent("Enable the project and workspace MCP");
    expect(sideRow).not.toHaveAttribute("aria-disabled");
  });
});
