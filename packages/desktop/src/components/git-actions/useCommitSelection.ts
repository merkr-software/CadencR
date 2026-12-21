import { useCallback, useEffect, useMemo, useState } from "react";
import type { UncommittedFile } from "@/api/generated";

/** The boxes the user touched, by path. */
type Choices = ReadonlyMap<string, boolean>;

const NO_CHOICES: Choices = new Map();

const isInside = (path: string, folder: string): boolean =>
  folder.endsWith("/") && path !== folder && path.startsWith(folder);

/**
 * Every row is selected unless the user said otherwise. Files keep changing
 * while the dialog is open, and a large untracked folder (`folder/`) can become
 * one row, or its files again: a folder holding a file the user left out is
 * left out whole, and a row follows its own choice or that of the closest
 * folder around it.
 */
function isSelected(choices: Choices, path: string): boolean {
  let closest = "";
  let selected = true;
  for (const [other, choice] of choices) {
    if (isInside(other, path)) {
      if (!choice) return false;
    } else if ((other === path || isInside(path, other)) && other.length > closest.length) {
      closest = other;
      selected = choice;
    }
  }
  return selected;
}

/** A choice on a folder replaces the older ones made on what it holds. */
function toggled(choices: Choices, path: string): Choices {
  const kept = [...choices].filter(([other]) => !isInside(other, path));
  return new Map(kept).set(path, !isSelected(choices, path));
}

/** Which rows a commit takes. The choices last until the dialog closes. */
export function useCommitSelection(
  open: boolean,
  files: readonly UncommittedFile[],
): [Set<string>, (path: string) => void] {
  const [choices, setChoices] = useState(NO_CHOICES);
  useEffect(() => {
    if (!open) setChoices(NO_CHOICES);
  }, [open]);
  const selected = useMemo(
    () => new Set(files.map((file) => file.path).filter((path) => isSelected(choices, path))),
    [choices, files],
  );
  const toggle = useCallback((path: string): void => {
    setChoices((previous) => toggled(previous, path));
  }, []);
  return [selected, toggle];
}
