// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { isRecordingShortcut } from "@/lib/shortcuts/recording";
import type { ShortcutKey } from "@/lib/shortcuts/registry";

import { ShortcutRecorder, type ShortcutRecorderProps } from "./ShortcutRecorder";

function press(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

function renderRecorder(props: Partial<ShortcutRecorderProps> = {}) {
  const onRecord = vi.fn<(keys: ShortcutKey[]) => void>();
  render(<ShortcutRecorder value={null} onRecord={onRecord} label="Shortcut" {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Shortcut" }));
  return onRecord;
}

describe("ShortcutRecorder", () => {
  it("records the next combo and pauses app shortcuts meanwhile", () => {
    const onRecord = renderRecorder();
    expect(isRecordingShortcut()).toBe(true);
    // A lone modifier is the start of a combo, not one.
    press({ key: "Control", code: "ControlLeft", ctrlKey: true });
    expect(onRecord).not.toHaveBeenCalled();

    const event = press({ key: "1", code: "Digit1", ctrlKey: true, altKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(onRecord).toHaveBeenCalledOnce();
    expect(onRecord.mock.calls[0][0]).toContain("1");
    expect(isRecordingShortcut()).toBe(false);
  });

  it("refuses a combo without an action modifier, or one validate rejects", () => {
    const onRecord = renderRecorder({
      validate: (combo) => (combo.keys.includes("b") ? "Taken" : null),
    });
    press({ key: "k", code: "KeyK", shiftKey: true });
    expect(screen.getByText(/with the key/)).toBeTruthy();
    press({ key: "b", code: "KeyB", ctrlKey: true, altKey: true });
    expect(screen.getByText("Taken")).toBeTruthy();
    expect(onRecord).not.toHaveBeenCalled();
    expect(isRecordingShortcut()).toBe(true);
  });

  it("says when a key can't be bound, and keeps listening", () => {
    const onRecord = renderRecorder();
    press({ key: ".", code: "Period", ctrlKey: true });
    expect(screen.getByText("This key can't be used in a shortcut.")).toBeTruthy();
    expect(onRecord).not.toHaveBeenCalled();
    expect(isRecordingShortcut()).toBe(true);
  });

  it("accepts a bare key when modifiers are not required", () => {
    const onRecord = renderRecorder({ requireModifier: false });
    press({ key: "F5", code: "F5" });
    expect(onRecord).toHaveBeenCalledWith(["f5"]);
  });

  it("cancels on Escape", () => {
    const onRecord = renderRecorder();
    press({ key: "Escape", code: "Escape" });
    expect(isRecordingShortcut()).toBe(false);
    expect(onRecord).not.toHaveBeenCalled();
  });

  it("offers to remove a bound combo only when one is bound", () => {
    const onClear = vi.fn();
    const view = render(
      <ShortcutRecorder value={null} onRecord={vi.fn()} onClear={onClear} label="Shortcut" />,
    );
    const clear = (): HTMLButtonElement =>
      screen.getByRole("button", { name: "Remove the shortcut" });
    expect(clear().disabled).toBe(true);
    view.rerender(
      <ShortcutRecorder
        value={["mod", "alt", "1"]}
        onRecord={vi.fn()}
        onClear={onClear}
        label="Shortcut"
      />,
    );
    fireEvent.click(clear());
    expect(onClear).toHaveBeenCalledOnce();
  });
});
