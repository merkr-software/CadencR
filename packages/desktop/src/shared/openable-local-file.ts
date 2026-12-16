/**
 * File types that are safe to hand to the operating system's default document
 * or media viewer. Unknown types stay blocked so agent-authored Markdown or
 * binary error prompts cannot turn `shell.openPath` into an executable, script,
 * application, or shortcut launcher.
 *
 * Shared between Electron main (`electron/main/ipc.ts`) and the renderer
 * (`EditorFileErrorState.tsx`) so UI affordances never drift from the main-
 * process allowlist.
 */
export const OPENABLE_LOCAL_FILE_EXTENSIONS = new Set([
  ".avif",
  ".bmp",
  ".csv",
  ".docx",
  ".gif",
  ".htm",
  ".html",
  ".ico",
  ".jpeg",
  ".jpg",
  ".json",
  ".m4a",
  ".m4v",
  ".markdown",
  ".md",
  ".mov",
  ".mp3",
  ".mp4",
  ".odp",
  ".ods",
  ".odt",
  ".ogg",
  ".pdf",
  ".png",
  ".pptx",
  ".rst",
  ".tif",
  ".tiff",
  ".toml",
  ".tsv",
  ".txt",
  ".wav",
  ".webm",
  ".webp",
  ".xlsx",
  ".xml",
  ".yaml",
  ".yml",
]);

export function localFileExtension(filePath: string): string {
  const slash = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  const base = filePath.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot).toLowerCase() : "";
}

export function isOpenableLocalFile(filePath: string): boolean {
  return OPENABLE_LOCAL_FILE_EXTENSIONS.has(localFileExtension(filePath));
}

export function assertOpenableLocalFile(canonicalPath: string): void {
  const extension = localFileExtension(canonicalPath);
  if (!OPENABLE_LOCAL_FILE_EXTENSIONS.has(extension)) {
    throw new Error(`Files of type ${extension || "(no extension)"} cannot be opened from links.`);
  }
}
