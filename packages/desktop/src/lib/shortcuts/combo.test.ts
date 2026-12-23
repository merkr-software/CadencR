// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import {
  findRegistryConflict,
  hasActionModifier,
  recordKeyPress,
  type RecordedCombo,
  type RecordedPress,
} from "./combo";
import { compileHotkeyMatcher } from "./match";
import { tokensToHotkeyString } from "./resolve";

type Mods = Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>>;

/**
 * happy-dom reports Ctrl+Alt as AltGraph, as Windows does. Chromium on macOS
 * and Linux reports AltGraph only for the AltGr key, which these presses don't hold.
 */
function keydown(key: string, code: string, mods: Mods = {}, keyCode = 0): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, code, keyCode, ...mods });
  const modifierState = event.getModifierState.bind(event);
  Object.defineProperty(event, "getModifierState", {
    value: (name: string): boolean => name !== "AltGraph" && modifierState(name),
  });
  return event;
}

function recorded(press: RecordedPress): RecordedCombo {
  if (press.status !== "recorded") throw new Error(`expected a combo, got ${press.status}`);
  return press.combo;
}

interface RoundTrip {
  name: string;
  event: KeyboardEvent;
  isMac: boolean;
  keys: string[] | "unsupported";
}

const ROUND_TRIPS: RoundTrip[] = [
  {
    name: "US ⌘⌥L (Option types ¬)",
    event: keydown("¬", "KeyL", { metaKey: true, altKey: true }, 76),
    isMac: true,
    keys: ["mod", "alt", "l"],
  },
  {
    name: "AZERTY ⌘A (the A key sits on KeyQ)",
    event: keydown("a", "KeyQ", { metaKey: true }, 65),
    isMac: true,
    keys: ["mod", "a"],
  },
  {
    name: "AZERTY macOS ⌘⌥A (key cap A on KeyQ)",
    event: keydown("æ", "KeyQ", { metaKey: true, altKey: true }, 65),
    isMac: true,
    keys: ["mod", "alt", "a"],
  },
  {
    name: "AZERTY ⌘, (the comma key sits on KeyM)",
    event: keydown(",", "KeyM", { metaKey: true }, 188),
    isMac: true,
    keys: ["mod", "comma"],
  },
  {
    name: "US ⌘⌥1 (Option types ¡)",
    event: keydown("¡", "Digit1", { metaKey: true, altKey: true }, 49),
    isMac: true,
    keys: ["mod", "alt", "1"],
  },
  {
    name: "US ⌘↑",
    event: keydown("ArrowUp", "ArrowUp", { metaKey: true }, 38),
    isMac: true,
    keys: ["mod", "up"],
  },
  {
    name: "Linux Ctrl+Alt+L",
    event: keydown("l", "KeyL", { ctrlKey: true, altKey: true }, 76),
    isMac: false,
    keys: ["mod", "alt", "l"],
  },
  {
    name: "Linux Ctrl+F5",
    event: keydown("F5", "F5", { ctrlKey: true }, 116),
    isMac: false,
    keys: ["mod", "f5"],
  },
  {
    name: "Linux Ctrl+PageUp",
    event: keydown("PageUp", "PageUp", { ctrlKey: true }),
    isMac: false,
    keys: ["mod", "PageUp"],
  },
  {
    name: "Linux AZERTY Ctrl+Shift+1 (the digit is shifted)",
    event: keydown("1", "Digit1", { ctrlKey: true, shiftKey: true }, 49),
    isMac: false,
    keys: ["mod", "shift", "1"],
  },
  // The bindings below would never fire, so they are refused at recording.
  {
    name: "Linux AZERTY Ctrl+& (unshifted digit row)",
    event: keydown("&", "Digit1", { ctrlKey: true }, 49),
    isMac: false,
    keys: "unsupported",
  },
  {
    name: "QWERTZ ⌘Ü (a letter on the bracket key)",
    event: keydown("ü", "BracketLeft", { metaKey: true }, 186),
    isMac: true,
    keys: "unsupported",
  },
  {
    name: "numpad with NumLock off (types End)",
    event: keydown("End", "Numpad1", { ctrlKey: true }, 35),
    isMac: false,
    keys: "unsupported",
  },
  {
    name: "Linux Super+L (the desktop's)",
    event: keydown("l", "KeyL", { metaKey: true }, 76),
    isMac: false,
    keys: "unsupported",
  },
];

describe("recordKeyPress", () => {
  it.each(ROUND_TRIPS)("$name", ({ event, isMac, keys }) => {
    const press = recordKeyPress(event, isMac);
    if (keys === "unsupported") {
      expect(press.status).toBe("unsupported");
      return;
    }
    const combo = recorded(press);
    expect(combo.keys).toEqual(keys);
    // The binding fires on the very press that recorded it.
    const platform = isMac ? "mac" : "linux";
    expect(compileHotkeyMatcher(tokensToHotkeyString(combo.keys), platform)(event)).toBe(true);
  });

  it("waits while only modifiers are held", () => {
    expect(recordKeyPress(keydown("Meta", "MetaLeft", { metaKey: true }), true).status).toBe(
      "pending",
    );
    expect(recordKeyPress(keydown("Shift", "ShiftLeft", { shiftKey: true }), true).status).toBe(
      "pending",
    );
  });

  it("keeps the Shift twin of a press the binding also answers to", () => {
    const digit = recorded(
      recordKeyPress(keydown("∞", "Digit5", { metaKey: true, altKey: true }, 53), true),
    );
    expect(digit.presses).toHaveLength(2);
    const letter = recorded(recordKeyPress(keydown("l", "KeyL", { metaKey: true }, 76), true));
    expect(letter.presses).toHaveLength(1);
  });
});

describe("hasActionModifier", () => {
  it("needs ⌘/Ctrl or ⌃, and takes Alt only off macOS where Option types characters", () => {
    expect(hasActionModifier(["mod", "1"], true)).toBe(true);
    expect(hasActionModifier(["ctrl", "1"], true)).toBe(true);
    expect(hasActionModifier(["alt", "1"], true)).toBe(false);
    expect(hasActionModifier(["alt", "1"], false)).toBe(true);
    expect(hasActionModifier(["shift", "1"], false)).toBe(false);
    expect(hasActionModifier(["1"], false)).toBe(false);
  });
});

describe("findRegistryConflict", () => {
  const mac = (event: KeyboardEvent): RecordedCombo => recorded(recordKeyPress(event, true));

  it("names the app shortcut the same press fires", () => {
    expect(findRegistryConflict(mac(keydown("b", "KeyB", { metaKey: true }, 66)))?.id).toBe(
      "toggle-sidebar",
    );
    expect(
      findRegistryConflict(mac(keydown("€", "Digit4", { metaKey: true, altKey: true }, 52)))?.id,
    ).toBe("custom-action-run-1-9");
    // AZERTY macOS: the key cap A, whatever Option types and wherever it sits.
    expect(
      findRegistryConflict(mac(keydown("æ", "KeyQ", { metaKey: true, altKey: true }, 65)))?.id,
    ).toBe("answer-newest-request");
  });

  it("catches a spelling the matcher treats as the same combo", () => {
    // ⌘⌥1–9 lets Shift through: ⌘⌥⇧9 still runs custom action 9.
    const shifted = mac(
      keydown("·", "Digit9", { metaKey: true, altKey: true, shiftKey: true }, 57),
    );
    expect(shifted.keys).toEqual(["mod", "alt", "shift", "9"]);
    expect(findRegistryConflict(shifted)?.id).toBe("custom-action-run-1-9");
  });

  it("follows the user's overrides and leaves out the shortcut being rebound", () => {
    const moved = { "toggle-sidebar": { keys: ["mod", "alt", "shift", "k"] } };
    const combo = mac(keydown("K", "KeyK", { metaKey: true, altKey: true, shiftKey: true }, 75));
    expect(findRegistryConflict(combo, moved)?.id).toBe("toggle-sidebar");
    expect(findRegistryConflict(combo, moved, "toggle-sidebar")).toBeUndefined();
    const commandB = mac(keydown("b", "KeyB", { metaKey: true }, 66));
    expect(findRegistryConflict(commandB, {}, "toggle-sidebar")).toBeUndefined();
  });
});
