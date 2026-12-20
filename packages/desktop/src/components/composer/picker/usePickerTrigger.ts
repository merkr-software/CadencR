import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  type LexicalEditor,
  type LexicalNode,
} from "lexical";
import { getTriggerMatch } from "@/components/prompt-editor/plugins/trigger-utils";

/** The `@query`, `@@query` or `/query` being typed before the caret. */
export interface PickerTrigger {
  /** Where it stands in the prompt: the same for as long as its query is typed. */
  id: string;
  query: string;
  atPromptStart: boolean;
}

/** The key that confirms a row. Only Enter would otherwise send the draft. */
export type ConfirmKey = "enter" | "tab";

interface TriggerState {
  trigger: PickerTrigger | null;
  /** Pressed before the list answered the query: confirms when the answer lands. */
  held: ConfirmKey | null;
  /** The answer a held key waited for had nothing to insert. */
  missed: boolean;
}

export interface PickerTriggerControls extends TriggerState {
  /** The editor's trigger right now: a keystroke ahead of the last render. */
  liveRef: RefObject<PickerTrigger | null>;
  hold: (key: ConfirmKey) => void;
  release: () => void;
  miss: () => void;
  /** Closes the picker until the caret leaves this trigger. */
  dismiss: () => void;
}

const CLOSED: TriggerState = { trigger: null, held: null, missed: false };

function $offsetInParent(node: LexicalNode): number {
  let offset = 0;
  for (let before = node.getPreviousSibling(); before; before = before.getPreviousSibling()) {
    offset += before.getTextContentSize();
  }
  return offset;
}

function $readTrigger(triggerChar: string): PickerTrigger | null {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return null;
  const node = selection.anchor.getNode();
  if (!$isTextNode(node)) return null;
  const match = getTriggerMatch(node, selection.anchor.offset, triggerChar);
  if (!match) return null;
  const parent = node.getParent();
  const offset = $offsetInParent(node) + match.triggerOffset;
  return {
    id: `${parent?.getKey() ?? ""}:${offset}`,
    query: match.query,
    atPromptStart: offset === 0 && parent !== null && parent.is($getRoot().getFirstChild()),
  };
}

function sameTrigger(a: PickerTrigger | null, b: PickerTrigger | null): boolean {
  return a?.id === b?.id && a?.query === b?.query && a?.atPromptStart === b?.atPromptStart;
}

/**
 * Follows the trigger the caret is in. Renders only when it changes, so plain
 * typing costs one read of the selection. Any change of query or place drops a
 * held key.
 */
export function usePickerTrigger(
  editor: LexicalEditor,
  triggerChar: string,
  allowsMidPrompt = true,
): PickerTriggerControls {
  const [state, setState] = useState<TriggerState>(CLOSED);
  const liveRef = useRef<PickerTrigger | null>(null);
  const dismissedRef = useRef<string | null>(null);

  useEffect(
    () =>
      editor.registerUpdateListener(({ editorState }) => {
        const found = editorState.read(() => $readTrigger(triggerChar));
        if (found?.id !== dismissedRef.current) dismissedRef.current = null;
        const usable =
          found && found.id !== dismissedRef.current && (allowsMidPrompt || found.atPromptStart)
            ? found
            : null;
        if (sameTrigger(liveRef.current, usable)) return;
        liveRef.current = usable;
        setState({ ...CLOSED, trigger: usable });
      }),
    [allowsMidPrompt, editor, triggerChar],
  );

  const hold = useCallback(
    (key: ConfirmKey) => setState({ trigger: liveRef.current, held: key, missed: false }),
    [],
  );
  const release = useCallback(
    () => setState((current) => (current.held ? { ...current, held: null } : current)),
    [],
  );
  const miss = useCallback(
    () => setState((current) => ({ ...current, held: null, missed: true })),
    [],
  );
  const dismiss = useCallback(() => {
    dismissedRef.current = liveRef.current?.id ?? null;
    liveRef.current = null;
    setState(CLOSED);
  }, []);

  return useMemo(
    () => ({ ...state, liveRef, hold, release, miss, dismiss }),
    [dismiss, hold, miss, release, state],
  );
}
