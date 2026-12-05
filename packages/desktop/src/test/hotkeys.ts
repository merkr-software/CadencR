import { parseHotkey, type HotkeyCallback, type HotkeyChord } from "@tanstack/hotkeys";

/** Invoke a mocked registration with the event and context the engine supplies. */
export function invokeRegisteredHotkey(
  callback: HotkeyCallback,
  hotkey: string,
  overrides: Partial<KeyboardEvent> = {},
): void {
  const parsedChord = parseHotkey(hotkey);
  const event = new KeyboardEvent("keydown", {
    key: overrides.key ?? parsedChord.key,
    code: overrides.code ?? parsedChord.code,
    ctrlKey: overrides.ctrlKey ?? parsedChord.ctrl,
    shiftKey: overrides.shiftKey ?? parsedChord.shift,
    altKey: overrides.altKey ?? parsedChord.alt,
    metaKey: overrides.metaKey ?? parsedChord.meta,
    isComposing: overrides.isComposing,
    repeat: overrides.repeat,
    location: overrides.location,
    bubbles: true,
    cancelable: true,
  });
  // Preserve the assertions attached to event-method spies in component tests.
  for (const method of ["preventDefault", "stopPropagation"] as const) {
    if (overrides[method]) Object.defineProperty(event, method, { value: overrides[method] });
  }
  callback(event, { kind: "chord", hotkey: hotkey as HotkeyChord, parsedChord });
}
