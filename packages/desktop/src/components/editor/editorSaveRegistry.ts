import { EditorOperationError } from "./editor-error-message";

interface SaveTarget {
  featureId: number;
  paneId: string;
  filePath: string;
}

// A cancelled Save As never authorizes a close. Other failures reject.
type SaveHandler = () => Promise<void | boolean>;
const registry = new Map<string, SaveHandler>();

function key({ featureId, paneId, filePath }: SaveTarget): string {
  return JSON.stringify([featureId, paneId, filePath]);
}

export function registerSave(target: SaveTarget, save: SaveHandler): () => void {
  const id = key(target);
  registry.set(id, save);
  return () => {
    if (registry.get(id) === save) registry.delete(id);
  };
}

export function unsavedChangesError(): EditorOperationError {
  const message = "The buffer still has unsaved changes. Please save again before closing.";
  return new EditorOperationError(message, (t) =>
    t(
      "workspace.editor.save.stillUnsaved",
      "The buffer still has unsaved changes. Please save again before closing.",
    ),
  );
}

export async function saveFile(target: SaveTarget): Promise<boolean> {
  const save = registry.get(key(target));
  if (!save) throw unsavedChangesError();
  return (await save()) !== false;
}

export async function saveAll(targets: SaveTarget[]): Promise<boolean> {
  // Native save dialogs must not stack or continue after cancellation.
  for (const target of targets) {
    if (!(await saveFile(target))) return false;
  }
  return true;
}
