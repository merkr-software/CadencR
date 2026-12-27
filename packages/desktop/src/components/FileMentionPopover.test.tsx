import { readFileSync } from "node:fs";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@/test-utils";
import { FileMentionPopover } from "./FileMentionPopover";

const APP = { path: "src/app.ts", isDir: false, positions: [4, 5] };
const COMPONENTS = { path: "src/components/", isDir: true, positions: [] };
const NO_GAPS = { skipped_entries: 0, invalid_ignore_rules: 0 };
const BASE = {
  listId: "files",
  query: "ap",
  phase: "ready",
  items: [APP, COMPONENTS],
  selectedIndex: 0,
  onSelect: vi.fn(),
} as const;

describe("FileMentionPopover", () => {
  it("renders files and folders as listbox options, name first, then where they are", () => {
    render(<FileMentionPopover {...BASE} />);
    expect(screen.getByRole("listbox", { name: "Files" })).toBeInTheDocument();
    const options = screen.getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual(["app.tssrc", "components/src"]);
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    expect(options[0]).toHaveAttribute("id", "files-opt-0");
    expect(screen.getByText("insert")).toBeInTheDocument();
  });

  it("gives a folder the glyph of the token it inserts", () => {
    render(<FileMentionPopover {...BASE} items={[COMPONENTS]} />);
    const glyph = screen.getByRole("option").querySelector("svg");
    expect(glyph).toHaveClass("fill-[var(--acc-cyan)]", "stroke-none");
    const css = readFileSync("src/components/prompt-editor/reference/prompt-reference.css", "utf8");
    const path = glyph?.querySelector("path")?.getAttribute("d");
    expect(css).toContain(`d='${path}'`);
  });

  it("emphasises the letters the search matched in the name", () => {
    render(<FileMentionPopover {...BASE} />);
    expect(screen.getByText("ap")).toHaveClass("cp-hl");
  });

  it("hands the item over on mouse down", async () => {
    const onSelect = vi.fn();
    const { user } = render(
      <FileMentionPopover {...BASE} items={[COMPONENTS]} onSelect={onSelect} />,
    );
    await user.pointer({ keys: "[MouseLeft>]", target: screen.getByRole("option") });
    expect(onSelect).toHaveBeenCalledWith(COMPONENTS);
  });

  it("notes what the search couldn't cover without blocking the options", () => {
    render(<FileMentionPopover {...BASE} gaps={{ skipped_entries: 1, invalid_ignore_rules: 2 }} />);
    const notes = screen.getAllByRole("status");
    expect(notes.map((note) => note.textContent)).toEqual([
      "1 item couldn't be read, so results may be incomplete.",
      "2 invalid patterns in ignore files were skipped, so some ignored files may appear.",
    ]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getAllByRole("option")).toHaveLength(2);
  });

  it("shows no note when the search covered everything", () => {
    render(<FileMentionPopover {...BASE} gaps={NO_GAPS} />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows why no file could be listed", () => {
    render(
      <FileMentionPopover
        {...BASE}
        phase="failed"
        items={[]}
        selectedIndex={-1}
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

  it("leaves Enter out of the footer while nothing is highlighted", () => {
    render(<FileMentionPopover {...BASE} isGuess selectedIndex={-1} />);
    expect(screen.getByText("No close match for “ap”")).toBeInTheDocument();
    expect(screen.getByText("insert")).toHaveTextContent("Tab");
    expect(document.querySelector('[data-kbd-key="Enter"]')).toBeNull();
  });

  it("is no listbox without options", () => {
    render(<FileMentionPopover {...BASE} items={[]} selectedIndex={-1} />);
    expect(screen.getByRole("status")).toHaveTextContent("No file matches “ap”");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});
