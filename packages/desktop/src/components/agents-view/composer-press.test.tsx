import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@/test-utils";
import { holdComposer, keepMenuComposerOpen } from "./composer-press";

function Pane({ menuOpen = false }: { menuOpen?: boolean }): ReactElement {
  return (
    <section
      tabIndex={-1}
      aria-label="Pane"
      onPointerDownCapture={keepMenuComposerOpen}
      onMouseDownCapture={holdComposer}
    >
      <button type="button">Enlarge</button>
      <div data-stream-dissolve>
        <button type="button">Copy</button>
        <nav aria-label="Your messages" />
      </div>
      <div>
        <button type="button">Remove from the queue</button>
        <div data-composer-card>
          <textarea aria-label="Message" />
          <button type="button" aria-expanded={menuOpen}>
            Model
          </button>
          <button type="button">Stop</button>
        </div>
      </div>
    </section>
  );
}

const button = (name: string): HTMLElement => screen.getByRole("button", { name });
const field = (): HTMLElement => screen.getByRole("textbox");

/** A press as the browser makes it: the focus follows unless the mousedown is prevented. */
function press(element: HTMLElement): void {
  fireEvent.pointerDown(element);
  if (fireEvent.mouseDown(element)) element.focus();
}

describe("a press on what the composer moves", () => {
  it("leaves a folded composer folded, and brings the focus to its pane", () => {
    render(<Pane />);
    press(button("Stop"));
    expect(screen.getByRole("region", { name: "Pane" })).toHaveFocus();
  });

  it("leaves an open composer open, from the stack above it and from the prompt rail", () => {
    render(<Pane />);
    field().focus();
    press(button("Remove from the queue"));
    expect(field()).toHaveFocus();
    press(screen.getByRole("navigation"));
    expect(field()).toHaveFocus();
  });

  it("keeps it open when its menu, which holds the focus, closes on the press", () => {
    render(<Pane menuOpen />);
    const focused = vi.fn();
    button("Model").addEventListener("focus", focused);
    press(button("Stop"));
    expect(focused).toHaveBeenCalled();
    expect(button("Stop")).toHaveFocus();
  });

  it("lets the focus go anywhere else", () => {
    render(<Pane />);
    press(field());
    expect(field()).toHaveFocus();
    for (const name of ["Stop", "Copy", "Enlarge"]) {
      press(button(name));
      expect(button(name)).toHaveFocus();
    }
  });
});
