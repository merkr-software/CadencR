import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@/test-utils";
import { ProjectColorPicker } from "./ProjectColorPicker";
import { PROJECT_COLORS } from "@/lib/project-colors";

describe("ProjectColorPicker", () => {
  it("renders one swatch per project color", () => {
    render(<ProjectColorPicker value="" onChange={vi.fn()} />);
    const swatches = screen.getAllByRole("radio");
    expect(swatches).toHaveLength(PROJECT_COLORS.length);
  });

  it("marks the active swatch as checked and calls onChange when another is clicked", () => {
    const onChange = vi.fn();
    render(<ProjectColorPicker value="3b82f6" onChange={onChange} />);
    const active = screen.getByRole("radio", { name: "#3b82f6" });
    expect(active).toHaveAttribute("aria-checked", "true");

    fireEvent.click(screen.getByRole("radio", { name: "#ef4444" }));
    expect(onChange).toHaveBeenCalledWith("ef4444");
  });

  it('clears the override when the user clicks "Reset"', () => {
    const onChange = vi.fn();
    render(<ProjectColorPicker value="3b82f6" onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(onChange).toHaveBeenCalledWith("");
  });

  it("saves a pasted hex once it is a whole color, whatever surrounds it", () => {
    const onChange = vi.fn();
    render(<ProjectColorPicker value="" onChange={onChange} />);
    const input = screen.getByRole("textbox", { name: "Custom hex" });

    fireEvent.change(input, { target: { value: "#aaB" } });
    expect(input).toHaveValue("aab");
    expect(onChange).not.toHaveBeenCalled();

    // Anything non-hex (or beyond six chars) must be stripped before save.
    fireEvent.change(input, { target: { value: "##aaBB!!cc99zz" } });
    expect(onChange).toHaveBeenCalledWith("aabbcc"); // lowercased + 6 chars
  });

  it("is one tab stop, walked with the arrows: a hue across, a shade down", async () => {
    const { user } = render(<ProjectColorPicker value="ef4444" onChange={vi.fn()} />);
    await user.tab();
    expect(screen.getByRole("radio", { name: "#ef4444" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("radio", { name: "#dc2626" })).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "#ea580c" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("textbox", { name: "Custom hex" })).toHaveFocus();
  });
});
