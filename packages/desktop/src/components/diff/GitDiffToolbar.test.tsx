import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DiffToolbarSlotContent, DiffToolbarSlotProvider, GitDiffToolbar } from "./GitDiffToolbar";

describe("GitDiffToolbar", () => {
  it("switches display modes and exposes viewed progress", () => {
    const onChange = vi.fn();
    render(
      <GitDiffToolbar
        diffMode="unified"
        onDiffModeChange={onChange}
        isPreferenceLoading={false}
        progress={{ viewedCount: 2, fileCount: 5, isPending: true }}
      />,
    );
    expect(screen.getByRole("toolbar", { name: "Diff display" })).toHaveTextContent(
      "2/5 viewed · Updating…",
    );
    const split = screen.getByRole("button", { name: "Split" });
    expect(split).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(split);
    expect(onChange).toHaveBeenCalledWith("split");
  });

  it("goes back to one column, omits absent progress and exposes preference loading", () => {
    render(<GitDiffToolbar diffMode="split" onDiffModeChange={vi.fn()} isPreferenceLoading />);
    expect(screen.queryByText(/viewed/)).not.toBeInTheDocument();
    const split = screen.getByRole("button", { name: "Split" });
    expect(split).toHaveAttribute("aria-busy", "true");
    expect(split).toBeDisabled();
  });
});

describe("DiffToolbarSlot", () => {
  it("shows the diff's controls in the row above it", () => {
    render(
      <DiffToolbarSlotProvider>
        {(controls) => (
          <>
            <header>{controls}</header>
            <main>
              <DiffToolbarSlotContent>
                <button type="button">Split</button>
              </DiffToolbarSlotContent>
            </main>
          </>
        )}
      </DiffToolbarSlotProvider>,
    );
    expect(screen.getByRole("banner")).toContainElement(
      screen.getByRole("button", { name: "Split" }),
    );
  });

  it("shows them in place where no row offers a slot", () => {
    render(
      <DiffToolbarSlotContent>
        <button type="button">Split</button>
      </DiffToolbarSlotContent>,
    );
    expect(screen.getByRole("button", { name: "Split" })).toBeInTheDocument();
  });
});
