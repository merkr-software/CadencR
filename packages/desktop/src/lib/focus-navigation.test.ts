// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  focusFollowedKeyboardNavigation,
  wasTabbedTo,
  noteFocus,
  noteFocusNavigationKey,
  notePointerPress,
} from "./focus-navigation";

function keydown(init: KeyboardEventInit): void {
  noteFocusNavigationKey(new KeyboardEvent("keydown", init));
}

describe("focusFollowedKeyboardNavigation", () => {
  // Reading consumes the recorded intent, which is also how a case resets the
  // module-level state for the next one.
  beforeEach(() => {
    focusFollowedKeyboardNavigation();
  });

  it("is false before the user has pressed anything", () => {
    expect(focusFollowedKeyboardNavigation()).toBe(false);
  });

  it("is true right after a focus-moving key", () => {
    keydown({ key: "Tab" });
    expect(focusFollowedKeyboardNavigation()).toBe(true);

    keydown({ key: "ArrowRight" });
    expect(focusFollowedKeyboardNavigation()).toBe(true);
  });

  it("ignores plain typing", () => {
    keydown({ key: "g" });
    expect(focusFollowedKeyboardNavigation()).toBe(false);
  });

  it("ignores modified keys, so a pane shortcut's focus side effect doesn't count", () => {
    keydown({ key: "Tab", metaKey: true });
    expect(focusFollowedKeyboardNavigation()).toBe(false);

    keydown({ key: "ArrowDown", altKey: true });
    expect(focusFollowedKeyboardNavigation()).toBe(false);
  });

  it("counts Shift+Tab but not shifted arrows, which extend a selection", () => {
    keydown({ key: "Tab", shiftKey: true });
    expect(focusFollowedKeyboardNavigation()).toBe(true);

    keydown({ key: "ArrowRight", shiftKey: true });
    expect(focusFollowedKeyboardNavigation()).toBe(false);

    keydown({ key: "Home", shiftKey: true });
    expect(focusFollowedKeyboardNavigation()).toBe(false);
  });

  it("spends the intent on the first focus only", () => {
    keydown({ key: "Tab" });

    expect(focusFollowedKeyboardNavigation()).toBe(true);
    // A later programmatic focus inside the same window can't reuse it.
    expect(focusFollowedKeyboardNavigation()).toBe(false);
  });
});

describe("wasTabbedTo", () => {
  const element = document.createElement("button");

  function focus(target: EventTarget): void {
    const event = new FocusEvent("focus");
    Object.defineProperty(event, "target", { value: target });
    noteFocus(event);
  }

  beforeEach(notePointerPress);

  it("is true for the element Tab led to, and only that one", () => {
    keydown({ key: "Tab" });
    focus(element);
    expect(wasTabbedTo(element)).toBe(true);
    expect(wasTabbedTo(document.createElement("button"))).toBe(false);
  });

  it("is false for a focus Tab did not cause", () => {
    focus(element);
    expect(wasTabbedTo(element)).toBe(false);

    keydown({ key: "ArrowDown" });
    focus(element);
    expect(wasTabbedTo(element)).toBe(false);
  });

  it("outlives a menu it opened, even right after Tab and walked with the arrows", () => {
    const menu = document.createElement("div");
    keydown({ key: "Tab" });
    focus(element);
    keydown({ key: "Enter" });
    focus(menu);
    keydown({ key: "ArrowDown" });
    focus(menu);
    keydown({ key: "Escape" });
    focus(element);
    expect(wasTabbedTo(element)).toBe(true);
    expect(wasTabbedTo(menu)).toBe(false);
  });

  it("ends with a pointer press, which also claims the focus that follows it", () => {
    keydown({ key: "Tab" });
    focus(element);
    notePointerPress();
    expect(wasTabbedTo(element)).toBe(false);

    keydown({ key: "Tab" });
    notePointerPress();
    focus(element);
    expect(wasTabbedTo(element)).toBe(false);
  });
});
