import { useRef, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@/test-utils";
import { useParkedPointer } from "./useParkedPointer";

function Pane(): ReactElement {
  const ref = useRef<HTMLElement>(null);
  const park = useParkedPointer(ref);
  return (
    <section ref={ref} aria-label="Pane" onPointerDownCapture={park}>
      <p>Transcript</p>
      <div data-composer-card>
        <textarea aria-label="Message" />
        <button type="button">Stop</button>
      </div>
    </section>
  );
}

const isParked = (): boolean =>
  screen.getByRole("region", { name: "Pane" }).hasAttribute("data-pointer-parked");

describe("useParkedPointer", () => {
  it("parks the pointer that opens the composer, until it goes somewhere", () => {
    render(<Pane />);
    fireEvent.pointerDown(screen.getByRole("textbox"), { clientX: 100, clientY: 100 });
    expect(isParked()).toBe(true);
    fireEvent.pointerMove(window, { clientX: 102, clientY: 101 });
    expect(isParked()).toBe(true);
    fireEvent.pointerMove(window, { clientX: 110, clientY: 100 });
    expect(isParked()).toBe(false);
  });

  it("lets go once the user types, and never holds a finger", () => {
    render(<Pane />);
    const field = screen.getByRole("textbox");
    fireEvent.pointerDown(field, { clientX: 100, clientY: 100, pointerType: "mouse" });
    fireEvent.keyDown(field, { key: "a" });
    expect(isParked()).toBe(false);
    fireEvent.pointerDown(field, { clientX: 100, clientY: 100, pointerType: "touch" });
    expect(isParked()).toBe(false);
  });

  it("leaves the transcript and an open composer alone", () => {
    render(<Pane />);
    fireEvent.pointerDown(screen.getByText("Transcript"), { clientX: 10, clientY: 10 });
    expect(isParked()).toBe(false);
    screen.getByRole("textbox").focus();
    fireEvent.pointerDown(screen.getByRole("textbox"), { clientX: 100, clientY: 100 });
    expect(isParked()).toBe(false);
  });

  it("leaves Stop, which stands on the folded composer, its click", () => {
    render(<Pane />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Stop" }));
    expect(isParked()).toBe(false);
  });
});
