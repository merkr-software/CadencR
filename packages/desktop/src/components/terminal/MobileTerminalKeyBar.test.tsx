// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MobileTerminalKeyBar } from "./MobileTerminalKeyBar";

describe("MobileTerminalKeyBar", () => {
  it.each([
    ["tab", "Tab"],
    ["esc", "Escape"],
  ])("presses %s as the %s key without stealing focus", (label, key) => {
    const onSendKey = vi.fn();
    render(<MobileTerminalKeyBar ctrlArmed={false} onToggleCtrl={vi.fn()} onSendKey={onSendKey} />);
    const keyDown = fireEvent.pointerDown(screen.getByRole("button", { name: label }));
    expect(onSendKey).toHaveBeenCalledExactlyOnceWith(key);
    expect(keyDown).toBe(false);
  });
  it("presses arrows by key name so the renderer applies the cursor mode", () => {
    const onSendKey = vi.fn();
    render(<MobileTerminalKeyBar ctrlArmed={false} onToggleCtrl={vi.fn()} onSendKey={onSendKey} />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Up" }));
    expect(onSendKey).toHaveBeenCalledExactlyOnceWith("ArrowUp");
  });
});
