import { useEffect, useRef } from "react";

import { isRecordingShortcut } from "@/lib/shortcuts/recording";

interface UseDialogSubmitShortcutOptions {
  open: boolean;
  /** Whether the dialog can submit now. */
  enabled?: boolean;
  onSubmit: (event: KeyboardEvent) => void;
}

/** Open dialogs that use the hook, the latest last. */
const openDialogs: symbol[] = [];

/** Every open modal, whether or not it uses the hook. Popovers share the role. */
const OPEN_MODALS = "[role='dialog'][data-state='open']:not([data-slot='popover-content'])";

/**
 * ⌘/Ctrl+Enter submits the dialog, wherever the focus is in it. The button it
 * presses must hold a `DialogSubmitHint`: without it the chord does nothing.
 *
 * Only the dialog in front answers. A delete confirmation opened from an editor
 * dialog must not save the editor, and the command palette opened over that
 * confirmation must not delete. A held key submits once.
 *
 * No `useWorkspaceActivity` check: a dialog is portaled out of its workspace, so
 * one opened from a hidden conversation (a failed commit's toast) is on screen.
 */
export function useDialogSubmitShortcut({
  open,
  enabled = true,
  onSubmit,
}: UseDialogSubmitShortcutOptions): void {
  const latestRef = useRef({ enabled, onSubmit });

  useEffect(() => {
    latestRef.current = { enabled, onSubmit };
  }, [enabled, onSubmit]);

  useEffect(() => {
    if (!open) return;
    const dialog = Symbol("dialog");
    openDialogs.push(dialog);

    function handleKeyDown(event: KeyboardEvent): void {
      if (!isDialogSubmitShortcut(event) || isRecordingShortcut()) return;
      if (openDialogs.at(-1) !== dialog || !frontModalShowsChord()) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || !latestRef.current.enabled) return;
      latestRef.current.onSubmit(event);
    }

    document.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      openDialogs.splice(openDialogs.indexOf(dialog), 1);
    };
  }, [open]);
}

/**
 * Modals are portaled to `<body>` as they open, so the last one is in front. If
 * it shows the chord it uses the hook, and is then the latest that does.
 */
function frontModalShowsChord(): boolean {
  const front = [...document.querySelectorAll(OPEN_MODALS)].at(-1);
  return front?.querySelector("[data-dialog-submit-hint]") != null;
}

function isDialogSubmitShortcut(event: KeyboardEvent): boolean {
  return event.key === "Enter" && (event.metaKey || event.ctrlKey);
}
