import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@/test-utils";
import { FileMentionPopover } from "./FileMentionPopover";

describe("FileMentionPopover", () => {
  it("renders files and folders as listbox options, name first", () => {
    render(
      <FileMentionPopover
        listId="files"
        items={[
          { path: "src/app.ts", isDir: false },
          { path: "src/components", isDir: true },
        ]}
        selectedIndex={0}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByRole("listbox", { name: "Files" })).toBeInTheDocument();
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    expect(options[0]).toHaveAttribute("id", "files-opt-0");
    expect(screen.getByText("app.ts")).toBeInTheDocument();
    expect(screen.getByText("components/")).toBeInTheDocument();
    expect(screen.getByText("insert")).toBeInTheDocument();
  });

  it("calls onSelect with the full path on mouse down", async () => {
    const onSelect = vi.fn();
    const { user } = render(
      <FileMentionPopover
        listId="files"
        items={[{ path: "src/utils.ts", isDir: false }]}
        selectedIndex={0}
        onSelect={onSelect}
      />,
    );
    await user.pointer({ keys: "[MouseLeft>]", target: screen.getByRole("option") });
    expect(onSelect).toHaveBeenCalledWith("src/utils.ts");
  });

  it("notes what the search couldn't cover without blocking the options", () => {
    render(
      <FileMentionPopover
        listId="files"
        items={[{ path: "src/app.ts", isDir: false }]}
        selectedIndex={0}
        onSelect={vi.fn()}
        gaps={{ skipped_entries: 1, invalid_ignore_rules: 2 }}
      />,
    );
    const notes = screen.getAllByRole("status");
    expect(notes.map((note) => note.textContent)).toEqual([
      "1 item couldn't be read, so results may be incomplete.",
      "2 invalid patterns in ignore files were skipped, so some ignored files may appear.",
    ]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getAllByRole("option")).toHaveLength(1);
  });

  it("shows no note when the search covered everything", () => {
    render(
      <FileMentionPopover
        listId="files"
        items={[{ path: "src/app.ts", isDir: false }]}
        selectedIndex={0}
        onSelect={vi.fn()}
        gaps={{ skipped_entries: 0, invalid_ignore_rules: 0 }}
      />,
    );
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows why no file could be listed", () => {
    render(
      <FileMentionPopover
        listId="files"
        items={[]}
        selectedIndex={0}
        onSelect={vi.fn()}
        error="The project folder can't be read"
        gaps={{ skipped_entries: 2, invalid_ignore_rules: 0 }}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("The project folder can't be read");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
    // Enter and Tab do nothing here: the footer offers only Esc.
    expect(screen.queryByText("insert")).not.toBeInTheDocument();
    expect(screen.queryByText("navigate")).not.toBeInTheDocument();
    expect(screen.getByText("close")).toBeInTheDocument();
  });
});
