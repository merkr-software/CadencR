import { describe, expect, it, vi } from "vitest";
import { Command as CommandPrimitive } from "cmdk";
import { FolderX } from "lucide-react";
import { render, screen } from "@/test-utils";
import type { PaletteSection } from "@/lib/command-palette/palette-types";
import { PaletteResults } from "./PaletteResults";

const NOTE = {
  key: "skipped-entries",
  icon: FolderX,
  text: "2 items couldn't be read, so results may be incomplete.",
};

function renderResults(sections: PaletteSection[]): void {
  render(
    <CommandPrimitive shouldFilter={false}>
      <PaletteResults
        sections={sections}
        projectNames={new Map()}
        now={0}
        onPick={vi.fn()}
        fallback={[]}
        emptyTitle="Nothing matched"
        emptyHint="Try other words"
      />
    </CommandPrimitive>,
  );
}

describe("PaletteResults", () => {
  it("notes what a group's rows may be missing above them", () => {
    renderResults([
      {
        id: "files",
        title: "Files",
        notes: [NOTE],
        entries: [{ kind: "file", key: "file:src/app.ts", path: "src/app.ts", positions: [] }],
      },
    ]);

    expect(screen.getByRole("status")).toHaveTextContent(NOTE.text);
    expect(screen.getByRole("option")).toHaveTextContent("app.ts");
    expect(screen.queryByText("Nothing matched")).not.toBeInTheDocument();
  });

  it("keeps the note when nothing matched, under the empty state", () => {
    renderResults([{ id: "files", title: "Files", notes: [NOTE], entries: [] }]);

    expect(screen.getByText("Nothing matched")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(NOTE.text);
  });
});
