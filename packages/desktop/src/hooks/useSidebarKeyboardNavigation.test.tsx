import { useRef, type ReactElement } from "react";
import { expect, it, vi } from "vitest";
import { focusFollowedKeyboardNavigation } from "@/lib/focus-navigation";
import { fireEvent, render, screen } from "@/test-utils";
import { useSidebarKeyboardNavigation } from "./useSidebarKeyboardNavigation";

function Rows(): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useSidebarKeyboardNavigation(ref, vi.fn(), null);
  return (
    <div ref={ref} data-focus-zone="left-sidebar">
      <button data-nav-item>One</button>
      <button data-nav-item>Two</button>
    </div>
  );
}

it("moves the focus as a keyboard navigation, so a row's details follow it", () => {
  render(<Rows />);
  screen.getByText("One").focus();
  expect(focusFollowedKeyboardNavigation()).toBe(false);

  const chord = { key: "ArrowDown", code: "ArrowDown", altKey: true };
  fireEvent.keyDown(document.activeElement!, { ...chord, ctrlKey: true });
  if (document.activeElement?.textContent === "One") {
    // `mod` is ⌘ on macOS, Control elsewhere.
    fireEvent.keyDown(document.activeElement, { ...chord, metaKey: true });
  }
  expect(document.activeElement).toHaveTextContent("Two");
  expect(focusFollowedKeyboardNavigation()).toBe(true);
});
