import type { Stats } from "node:fs";
import { lstat, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";

import { errnoCode } from "../errno";

const MAX_FILE_SIZE = 2 * 1024 * 1024;
const MAX_COMPARED_FILES = 2000;
const LINKED_WORKTREE = /[\\/]worktrees[\\/][^\\/\n]+\s*$/;

/** The folder a conversation works in, and the checkout around it. */
export interface ConversationFolder {
  /** Canonical working folder. */
  cwd: string;
  /** Canonical root of its Git checkout; `cwd` outside Git. */
  checkout: string;
}

export interface WorkspaceFile {
  /** Relative to the working folder, absolute above it. */
  path: string;
  content: string;
  modifiedAt: number;
}

export function isLibraryPath(file: string): boolean {
  return file.split("/").includes("node_modules");
}

function isInside(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

async function ifPresent<T>(operation: Promise<T>): Promise<T | null> {
  try {
    return await operation;
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

/** Folders from `start` up to the root of the disk. */
function* ancestors(start: string): Generator<string> {
  for (let dir = start; ; dir = path.dirname(dir)) {
    yield dir;
    if (dir === path.dirname(dir)) return;
  }
}

export async function conversationFolder(workingDir: string): Promise<ConversationFolder | null> {
  const cwd = await ifPresent(realpath(workingDir));
  if (!cwd) return null;
  for (const dir of ancestors(cwd)) {
    if (await ifPresent(lstat(path.join(dir, ".git")))) return { cwd, checkout: dir };
  }
  return { cwd, checkout: cwd };
}

/** A worktree kept inside another checkout is a different copy of the code. */
async function isInOtherWorktree(checkout: string, file: string): Promise<boolean> {
  for (const dir of ancestors(path.dirname(file))) {
    if (dir === checkout) return false;
    const marker = path.join(dir, ".git");
    const info: Stats | null = await ifPresent(lstat(marker));
    if (!info) continue;
    // A linked worktree points at `<repository>/.git/worktrees/<name>`; a
    // submodule (`…/modules/<name>`) or a nested repository belongs to this one.
    if (info.isFile() && LINKED_WORKTREE.test(await readFile(marker, "utf8"))) return true;
  }
  return false;
}

/**
 * Reads `claimed`, a path supplied by a web page, only when it really is a
 * source file of this conversation's checkout: `..` and links are resolved
 * first, and another worktree, another project or a library gives `null`.
 */
export async function openWorkspaceFile(
  folder: ConversationFolder,
  claimed: string,
): Promise<WorkspaceFile | null> {
  if (!path.isAbsolute(claimed) || claimed.includes("\0")) return null;
  const file = await ifPresent(realpath(claimed));
  if (!file || !isInside(folder.checkout, file) || isLibraryPath(file)) return null;
  if (path.relative(folder.checkout, file).split(path.sep).includes(".git")) return null;
  if (await isInOtherWorktree(folder.checkout, file)) return null;
  const info = await stat(file);
  if (!info.isFile() || info.size > MAX_FILE_SIZE) return null;
  return {
    path: isInside(folder.cwd, file) ? path.relative(folder.cwd, file) : file,
    content: await readFile(file, "utf8"),
    modifiedAt: info.mtimeMs,
  };
}

/**
 * Whether one of these files of the checkout was modified after `time` (epoch
 * ms). Others are left alone: the list comes from the page.
 */
export async function changedSince(
  checkout: string,
  files: string[],
  time: number,
): Promise<boolean> {
  const own = files.filter((file) => isInside(checkout, file) && !isLibraryPath(file));
  if (own.length > MAX_COMPARED_FILES) return true;
  const infos = await Promise.all(own.map((file) => ifPresent(stat(file))));
  return infos.some((info) => info !== null && info.mtimeMs > time);
}
