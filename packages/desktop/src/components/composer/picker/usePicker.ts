import { useCallback, useEffect, useId, useRef, useState, type RefObject } from "react";
import {
  BLUR_COMMAND,
  COMMAND_PRIORITY_HIGH,
  KEY_ARROW_DOWN_COMMAND,
  KEY_ARROW_UP_COMMAND,
  KEY_ENTER_COMMAND,
  KEY_ESCAPE_COMMAND,
  KEY_TAB_COMMAND,
  type LexicalEditor,
} from "lexical";
import { composerOptionId } from "@/components/composer/ComposerPopover";
import {
  useComposerPopoverAnchor,
  type ComposerPopoverAnchor,
} from "@/components/prompt-editor/plugins/trigger-utils";
import type { ConfirmKey, PickerTrigger, PickerTriggerControls } from "./usePickerTrigger";

/**
 * Whether the rows on screen answer the query on screen. Only a `ready` list
 * has an active row: under `pending` the rows are an older query's.
 */
export type PickerPhase = "pending" | "ready" | "failed";

interface PickerOptions<T> {
  editor: LexicalEditor;
  trigger: PickerTriggerControls;
  isOpen: boolean;
  phase: PickerPhase;
  items: readonly T[];
  itemId: (item: T) => string;
  /**
   * The query names the first row, so it is highlighted and Enter inserts it.
   * Otherwise nothing is highlighted until an arrow moves, and Enter sends.
   */
  preselect: boolean;
  isDisabled?: (item: T) => boolean;
  onPick: (item: T) => void;
}

export interface Picker {
  listId: string;
  /** -1 while no row is active. */
  selectedIndex: number;
  /** Null while there is nothing to show. */
  anchor: ComposerPopoverAnchor | null;
}

/** The row an arrow reached, kept by identity: a refetch may move it. */
interface Selection {
  trigger: PickerTrigger | null;
  id: string;
}

function activeIndex<T>(
  { phase, items, itemId, preselect, trigger }: PickerOptions<T>,
  selection: Selection | null,
): number {
  if (phase !== "ready" || items.length === 0) return -1;
  if (selection && selection.trigger === trigger.trigger) {
    const index = items.findIndex((item) => itemId(item) === selection.id);
    if (index !== -1) return index;
  }
  return preselect ? 0 : -1;
}

/**
 * One keyboard and screen-reader contract for the composer's pickers: ↑↓ move,
 * Enter and Tab insert, Esc closes. Enter pressed before the list answers
 * waits for the answer to that very query. It is given back to the editor
 * (which sends) only when a settled list has nothing it may insert. Shift+Enter
 * is always the editor's.
 */
export function usePicker<T>(options: PickerOptions<T>): Picker {
  const { editor, isOpen, items, phase, preselect, trigger, isDisabled, onPick } = options;
  const listId = useId();
  const [selection, setSelection] = useState<Selection | null>(null);
  const selectedIndex = isOpen ? activeIndex(options, selection) : -1;
  const anchor = useComposerPopoverAnchor(editor, isOpen);

  const insert = useCallback(
    (item: T) => {
      if (!isDisabled?.(item)) onPick(item);
    },
    [isDisabled, onPick],
  );

  const { held, liveRef, miss } = trigger;
  useEffect(() => {
    if (!held || (isOpen && phase === "pending") || liveRef.current !== trigger.trigger) return;
    const first = phase === "ready" && (preselect || held === "tab") ? items[0] : undefined;
    miss();
    if (isOpen && first) insert(first);
  }, [held, insert, isOpen, items, liveRef, miss, phase, preselect, trigger.trigger]);

  const latestRef = useRef({ options, selectedIndex, insert, setSelection });
  latestRef.current = { options, selectedIndex, insert, setSelection };
  usePickerKeys(editor, isOpen, latestRef);

  const hasActiveRow = anchor !== null && selectedIndex !== -1;
  useListboxAria(
    editor,
    isOpen && anchor !== null && items.length > 0 ? listId : null,
    hasActiveRow ? composerOptionId(listId, selectedIndex) : null,
  );
  return { listId, selectedIndex, anchor: isOpen ? anchor : null };
}

interface LatestPicker<T> {
  options: PickerOptions<T>;
  selectedIndex: number;
  insert: (item: T) => void;
  setSelection: (selection: Selection) => void;
}

/** Whether a keystroke newer than the last render changed the query. */
function isBehindEditor<T>({ trigger }: PickerOptions<T>): boolean {
  return trigger.liveRef.current !== trigger.trigger;
}

function confirmRow<T>(latest: LatestPicker<T>, key: ConfirmKey): boolean {
  const { options, selectedIndex, insert } = latest;
  const { trigger, phase, items } = options;
  if (!trigger.liveRef.current) return false;
  if (phase === "pending" || isBehindEditor(options)) {
    trigger.hold(key);
    return true;
  }
  if (phase === "failed") return true;
  const item = items[selectedIndex] ?? (key === "tab" ? items[0] : undefined);
  if (item === undefined) return false;
  insert(item);
  return true;
}

function moveSelection<T>(latest: LatestPicker<T>, delta: 1 | -1): boolean {
  const { options, selectedIndex, setSelection } = latest;
  const { trigger, phase, items, itemId } = options;
  trigger.release();
  if (phase === "pending" || isBehindEditor(options)) return true;
  if (items.length === 0) return phase === "failed";
  const from = selectedIndex === -1 && delta === -1 ? 0 : selectedIndex;
  const target = items[(from + delta + items.length) % items.length];
  if (target !== undefined) setSelection({ trigger: trigger.trigger, id: itemId(target) });
  return true;
}

function usePickerKeys<T>(
  editor: LexicalEditor,
  isOpen: boolean,
  latestRef: RefObject<LatestPicker<T>>,
): void {
  useEffect(() => {
    if (!isOpen) return;
    const handled = (event: KeyboardEvent | null, owned: boolean): boolean => {
      if (owned) event?.preventDefault();
      return owned;
    };
    const unregister = [
      editor.registerCommand(
        KEY_ARROW_DOWN_COMMAND,
        (event) => handled(event, moveSelection(latestRef.current, 1)),
        COMMAND_PRIORITY_HIGH,
      ),
      editor.registerCommand(
        KEY_ARROW_UP_COMMAND,
        (event) => handled(event, moveSelection(latestRef.current, -1)),
        COMMAND_PRIORITY_HIGH,
      ),
      editor.registerCommand(
        KEY_ENTER_COMMAND,
        (event) => {
          if (event?.shiftKey) {
            // A new line, wherever the list stands: the editor's key, not ours.
            latestRef.current.options.trigger.release();
            return false;
          }
          return handled(event, confirmRow(latestRef.current, "enter"));
        },
        COMMAND_PRIORITY_HIGH,
      ),
      editor.registerCommand(
        KEY_TAB_COMMAND,
        (event) => handled(event, confirmRow(latestRef.current, "tab")),
        COMMAND_PRIORITY_HIGH,
      ),
      editor.registerCommand(
        KEY_ESCAPE_COMMAND,
        (event) => {
          // The picker owns this Esc: nothing above the editor (agent stop,
          // pane close) may also react to it.
          event?.stopPropagation();
          latestRef.current.options.trigger.dismiss();
          return handled(event, true);
        },
        COMMAND_PRIORITY_HIGH,
      ),
      editor.registerCommand(
        BLUR_COMMAND,
        () => {
          latestRef.current.options.trigger.release();
          return false;
        },
        COMMAND_PRIORITY_HIGH,
      ),
    ];
    return () => unregister.forEach((stop) => stop());
  }, [editor, isOpen, latestRef]);
}

/**
 * Points the editor at the list on screen. The editor stays a multiline
 * `textbox`: `combobox` is single-line, and `textbox` takes no
 * `aria-expanded`, so the popup is described by `aria-haspopup`,
 * `aria-autocomplete` and the active option.
 */
function useListboxAria(
  editor: LexicalEditor,
  listId: string | null,
  activeOptionId: string | null,
): void {
  useEffect(() => {
    const root = editor.getRootElement();
    if (!root || !listId) return;
    root.setAttribute("aria-haspopup", "listbox");
    root.setAttribute("aria-autocomplete", "list");
    root.setAttribute("aria-controls", listId);
    return () => {
      // Another picker may have taken over since (`@` becoming `@@`).
      if (root.getAttribute("aria-controls") !== listId) return;
      root.removeAttribute("aria-haspopup");
      root.removeAttribute("aria-autocomplete");
      root.removeAttribute("aria-controls");
    };
  }, [editor, listId]);
  useEffect(() => {
    const root = editor.getRootElement();
    if (!root || !activeOptionId) return;
    root.setAttribute("aria-activedescendant", activeOptionId);
    return () => {
      if (root.getAttribute("aria-activedescendant") === activeOptionId) {
        root.removeAttribute("aria-activedescendant");
      }
    };
  }, [activeOptionId, editor]);
}
