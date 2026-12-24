// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { tabMovesFocus } from "./agent-prompt-focus";

function shiftTab(init: KeyboardEventInit = {}): KeyboardEvent {
  return new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, ...init });
}

const CONTROL = "<button data-focus></button>";

/** A conversation pane around a composer, with `control` beside the prompt. */
function pane(control = "", around = ""): string {
  return `<section tabindex="0" ${around}>
    <div data-agent-prompt-bar="true">
      <div data-prompt-editor-anchor><div tabindex="0" role="textbox"></div></div>
      ${control}
    </div>
  </section>`;
}

function mount(html: string): Element | null {
  document.body.innerHTML = html;
  return document.querySelector("[data-agent-prompt-bar]");
}

function focus(how: "click" | "Tab", selector = "[data-focus]"): void {
  const element = document.querySelector<HTMLElement>(selector);
  if (how === "click") element?.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  else window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
  element?.focus();
  expect(document.activeElement).toBe(element);
}

describe("tabMovesFocus", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    window.dispatchEvent(new Event("pointerdown"));
  });

  it.each([
    ["a composer control", pane(CONTROL)],
    ["a focusable row outside the composer", `${pane()}<li tabindex="0" data-focus></li>`],
    [
      "a list in the transcript",
      `<div data-transcript-scroller tabindex="0" data-focus></div>${pane()}`,
    ],
  ])("walks back from %s the user tabbed to", (_, html) => {
    const composer = mount(html);
    focus("Tab");
    expect(tabMovesFocus(shiftTab(), composer)).toBe(true);
  });

  it("still walks back when a menu the control opened handed the focus back", () => {
    const composer = mount(pane(`${CONTROL}<div tabindex="-1" data-menu></div>`));
    focus("Tab");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    document.querySelector<HTMLElement>("[data-menu]")?.focus();
    document.querySelector<HTMLElement>("[data-focus]")?.focus();
    expect(tabMovesFocus(shiftTab(), composer)).toBe(true);
  });

  it("walks back from a field, even a clicked one", () => {
    const composer = mount(pane("<textarea data-focus></textarea>"));
    focus("click");
    expect(tabMovesFocus(shiftTab(), composer)).toBe(true);
  });

  it.each([
    ["a composer control", pane(CONTROL)],
    ["a picker's button", pane('<button role="combobox" data-focus></button>')],
    ["the transcript", `<div data-transcript-scroller tabindex="0" data-focus></div>${pane()}`],
    ["a resize handle", `${pane()}<div role="separator" tabindex="0" data-focus></div>`],
  ])("keeps the shortcut on %s the user clicked", (_, html) => {
    const composer = mount(html);
    focus("click");
    expect(tabMovesFocus(shiftTab(), composer)).toBe(false);
  });

  it("keeps the shortcut on a control tabbed to, then clicked", () => {
    const composer = mount(pane(CONTROL));
    focus("Tab");
    focus("click");
    expect(tabMovesFocus(shiftTab(), composer)).toBe(false);
  });

  it.each(["click", "Tab"] as const)("keeps the shortcut in the prompt (%s)", (how) => {
    const composer = mount(pane());
    focus(how, "[role=textbox]");
    expect(tabMovesFocus(shiftTab(), composer)).toBe(false);
  });

  it("keeps the shortcut with nothing focused", () => {
    expect(tabMovesFocus(shiftTab(), mount(pane()))).toBe(false);
  });

  it("keeps the shortcut on the pane around the composer", () => {
    const composer = mount(pane("", "data-focus"));
    focus("Tab");
    expect(tabMovesFocus(shiftTab(), composer)).toBe(false);
  });

  it("keeps the shortcut in a menu, where Tab moves nothing", () => {
    const composer = mount(
      `${pane()}<div role="menu"><div role="menuitem" tabindex="0" data-focus></div></div>`,
    );
    focus("Tab");
    expect(tabMovesFocus(shiftTab(), composer)).toBe(false);
  });

  it.each([
    ["another key", new KeyboardEvent("keydown", { key: "m" })],
    ["Tab with another modifier", shiftTab({ ctrlKey: true })],
    ["the command palette", new KeyboardEvent("keydown")],
  ])("never holds back a shortcut run by %s", (_, event) => {
    const composer = mount(pane(CONTROL));
    focus("Tab");
    expect(tabMovesFocus(event, composer)).toBe(false);
  });
});
