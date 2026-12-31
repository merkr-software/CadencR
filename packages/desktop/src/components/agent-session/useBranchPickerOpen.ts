import { useCallback, useRef, useState } from "react";
import { useComposerEditorFocus } from "@/components/composer/ComposerContext";
import { focusInSkillWizard } from "@/components/composer/skill-wizard-focus";
import { useScopedShortcut } from "@/hooks/useShortcut";

interface BranchPickerOpen {
  open: boolean;
  setOpen: (open: boolean) => void;
  /** The list's search. It is for one visit: the picker reopens on the whole list. */
  query: string;
  setQuery: (query: string) => void;
  /** For the popover: where the focus goes once it has closed. */
  contentProps: {
    onInteractOutside: () => void;
    onCloseAutoFocus: (event: Event) => void;
    /** The same, for the phone layout's sheet (a narrow desktop window has one too). */
    sheetOnCloseAutoFocus: (event: Event) => void;
  };
}

/**
 * Open state of a list of the launch line (the branch's, or the project's with
 * `shortcutId`). Its shortcut opens it from anywhere in the Agent tab, and
 * closes it. The focus then goes to the prompt, where the user was typing, not
 * to the trigger they never touched.
 */
export function useBranchPickerOpen(
  shortcutEnabled: boolean,
  shortcutId: "agent-launch-branch" | "agent-launch-project" = "agent-launch-branch",
): BranchPickerOpen {
  const [open, setOpenState] = useState(false);
  const [query, setQuery] = useState("");
  const focusPrompt = useComposerEditorFocus();
  const returnToPrompt = useRef(false);
  const setOpen = useCallback((next: boolean) => {
    setOpenState(next);
    if (!next) return;
    setQuery("");
    returnToPrompt.current = false;
  }, []);

  useScopedShortcut(
    shortcutId,
    (event) => {
      // Once open, the list has the focus, whatever a wizard behind it claims.
      if (!open && focusInSkillWizard()) return;
      event.preventDefault();
      setOpen(!open);
      returnToPrompt.current = true;
    },
    "agent",
    { enabled: shortcutEnabled },
  );

  // A press elsewhere takes the focus there.
  const onInteractOutside = useCallback(() => {
    returnToPrompt.current = false;
  }, []);
  const onCloseAutoFocus = useCallback(
    (event: Event) => {
      const wanted = returnToPrompt.current;
      returnToPrompt.current = false;
      if (!wanted || !focusPrompt) return;
      event.preventDefault();
      focusPrompt();
    },
    [focusPrompt],
  );

  return {
    open,
    setOpen,
    query,
    setQuery,
    contentProps: { onInteractOutside, onCloseAutoFocus, sheetOnCloseAutoFocus: onCloseAutoFocus },
  };
}
