import { useMemo, useRef, type DependencyList } from "react";
import { useHotkeys as useTanStackHotkeys } from "@tanstack/react-hotkeys";
import {
  normalizeHotkey,
  type ConflictBehavior,
  type HotkeyCallback,
  type HotkeyCallbackContext,
  type RegisterableHotkey,
} from "@tanstack/hotkeys";
import type { UseHotkeyOptions } from "@tanstack/react-hotkeys";
import {
  useWorkspaceActivity,
  type WorkspaceActivity,
} from "@/components/workspace-pool/workspace-activity";
import { expandCharacterHotkey } from "@/lib/shortcuts/character-hotkeys";
import { isTypingIntoField } from "@/lib/shortcuts/hotkey-compat";
import { isRecordingShortcut } from "@/lib/shortcuts/recording";
import { shellOwnsKeyEvent } from "@/lib/shortcuts/shell-keys";

export type ShortcutKeys = string | string[];

export interface ShortcutHotkeyOptions extends Omit<
  UseHotkeyOptions,
  "conflictBehavior" | "ignoreInputs"
> {
  conflictBehavior?: ConflictBehavior;
  enableOnContentEditable?: boolean;
  enableOnFormTags?: boolean;
  ignoreInputs?: boolean;
}

const HOTKEY_DEFAULTS = {
  conflictBehavior: "allow" as const,
  ignoreInputs: false,
  preventDefault: false,
  stopPropagation: false,
};

interface ExpandedHotkey {
  exactKeys?: string[];
  hotkey: string;
}

function resolveIgnoreInputs(options: ShortcutHotkeyOptions | undefined): boolean {
  if (options?.ignoreInputs !== undefined) return options.ignoreInputs;

  const enableOnFormTags = options?.enableOnFormTags ?? false;
  const enableOnContentEditable = options?.enableOnContentEditable ?? false;
  return !(enableOnFormTags || enableOnContentEditable);
}

function toTanStackOptions(options: ShortcutHotkeyOptions | undefined): UseHotkeyOptions {
  const {
    enableOnContentEditable: _editable,
    enableOnFormTags: _forms,
    ...tanStackOptions
  } = options ?? {};

  return {
    ...HOTKEY_DEFAULTS,
    ...tanStackOptions,
    // Applied in `toHotkeyCallback` once the event is known to be ours, so a
    // key left to the terminal (or an exact-key mismatch) keeps its default.
    preventDefault: false,
    stopPropagation: false,
    // Checked in `toHotkeyCallback`: the engine's own check also skips keys in
    // buttons and ARIA widgets (see `hotkey-compat`).
    ignoreInputs: false,
  };
}

function normalizeShortcutInput(hotkey: string): string {
  return normalizeHotkey(hotkey);
}

function dedupeHotkeys(hotkeys: ExpandedHotkey[]): ExpandedHotkey[] {
  const seen = new Set<string>();
  return hotkeys.filter((hotkey) => {
    const key = `${hotkey.hotkey}:${hotkey.exactKeys?.join("|") ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function expandShortcutInput(keys: ShortcutKeys): ExpandedHotkey[] {
  const rawHotkeys =
    typeof keys === "string" && keys.includes(",") && !keys.includes("+") ? keys.split(",") : keys;
  const hotkeys = Array.isArray(rawHotkeys) ? rawHotkeys : [rawHotkeys];
  return dedupeHotkeys(
    hotkeys.flatMap(expandCharacterHotkey).map((hotkey) => ({
      ...hotkey,
      hotkey: normalizeShortcutInput(hotkey.hotkey),
    })),
  );
}

function toHotkeyCallback(
  definition: ExpandedHotkey,
  callback: HotkeyCallback,
  options: ShortcutHotkeyOptions | undefined,
  activity: WorkspaceActivity,
): HotkeyCallback {
  return (event: KeyboardEvent, context: HotkeyCallbackContext) => {
    // A workspace kept mounted but hidden (see `WorkspacePool`) handles no key.
    // Read when the key arrives: re-binding on every switch would re-render
    // each shortcut's host in two whole workspaces.
    if (!activity.isActive() || isRecordingShortcut()) return;
    if (resolveIgnoreInputs(options) && isTypingIntoField(event)) return;
    // Optional Shift is already expanded explicitly for layout-produced glyphs.
    const chord = context.kind === "chord" ? context.parsedChord : context.parsedSequence.at(-1);
    if (event.shiftKey !== chord?.shift) return;
    if (definition.exactKeys && !definition.exactKeys.includes(event.key)) return;
    if (shellOwnsKeyEvent(event)) return;
    if (options?.preventDefault) event.preventDefault();
    if (options?.stopPropagation) event.stopPropagation();
    callback(event, context);
  };
}

export function useAppHotkeys(
  keys: ShortcutKeys,
  callback: HotkeyCallback,
  options?: ShortcutHotkeyOptions,
  _deps?: DependencyList,
): void {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;

  const activity = useWorkspaceActivity();
  const hotkeys = useMemo(() => expandShortcutInput(keys), [keys]);
  const tanStackOptions = useMemo(() => toTanStackOptions(options), [options]);
  const definitions = useMemo(
    () =>
      hotkeys.map((definition) => ({
        hotkey: definition.hotkey as RegisterableHotkey,
        callback: toHotkeyCallback(
          definition,
          (event, context) => {
            callbackRef.current(event, context);
          },
          options,
          activity,
        ),
        options: tanStackOptions,
      })),
    [activity, hotkeys, options, tanStackOptions],
  );

  useTanStackHotkeys(definitions);
}
