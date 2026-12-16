import { isAxiosError } from "axios";
import { isUnambiguousLocalFsPath } from "@/components/prompt-editor/file-reference";
import { fileUriToPath, isFileUri } from "@/lib/lsp/file-uri";
import { isAbsolutePath, normalizePosixPath, WINDOWS_DRIVE_PREFIX } from "@/lib/relative-path";

const NON_FILE_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

export function parentDirectoryOf(filePath: string): string {
  const slash = filePath.lastIndexOf("/");
  if (slash === -1) return "";
  return slash === 0 ? "/" : filePath.slice(0, slash);
}

/**
 * Shared local path resolver for both links and images inside an in-editor
 * Markdown preview.
 *
 * Returns ordered candidate paths to try against the backend:
 * - Remote / inline URLs (`https:`, `data:`, `//cdn…`, foreign `file://host`)
 *   return `[]`.
 * - Explicit `file://`, `~/…`, Windows drive paths, and unambiguous OS roots
 *   (`/tmp/…`, `/Users/…`) return a single canonical candidate.
 * - Leading `/` repo-style paths (`/assets/a.png`) return a single
 *   repo-root-relative candidate (`assets/a.png`).
 * - Relative paths inside a nested workspace document (`docs/guides/setup.md`,
 *   `packages/desktop/README.md`) resolve file-relative first (matching GitHub
 *   and standard Markdown: `[App](src/App.tsx)` -> `packages/desktop/src/App.tsx`,
 *   `![](img/a.png)` -> `docs/guides/img/a.png`). For bare relative targets
 *   (not explicitly prefixed with `./` or `../`), a second repo-root-relative
 *   candidate (`src/App.tsx`, `img/a.png`) is appended so agent-written links
 *   to repo-root paths still resolve when the file-relative path does not exist.
 */
function resolveDirectPreviewTarget(clean: string): string[] | null {
  if (isFileUri(clean)) {
    const decoded = fileUriToPath(clean);
    return decoded ? [decoded] : [];
  }
  if (WINDOWS_DRIVE_PREFIX.test(clean)) return [clean];
  if (NON_FILE_SCHEME.test(clean) || clean.startsWith("//")) return [];
  if (clean.startsWith("~/")) return [clean];
  if (isUnambiguousLocalFsPath(clean)) {
    const normalized = normalizePosixPath("", clean, true);
    return normalized ? [normalized] : [];
  }
  if (clean.startsWith("/")) {
    const repoRelative = normalizePosixPath("", clean, false);
    return repoRelative ? [repoRelative] : [];
  }
  return null;
}

function resolveRelativePreviewCandidates(baseDir: string, clean: string): string[] {
  if (!baseDir) {
    const normalized = normalizePosixPath("", clean, false);
    return normalized ? [normalized] : [];
  }
  const isExternalBase = isAbsolutePath(baseDir);
  const fileRelative = normalizePosixPath(baseDir, clean, isExternalBase);
  if (isExternalBase) return fileRelative ? [fileRelative] : [];

  const candidates = fileRelative ? [fileRelative] : [];
  const isExplicitRelative = clean.startsWith("./") || clean.startsWith("../");
  if (!isExplicitRelative) {
    const repoRelative = normalizePosixPath("", clean, false);
    if (repoRelative && repoRelative !== fileRelative) candidates.push(repoRelative);
  }
  return candidates;
}

export function resolvePreviewLocalPathCandidates(
  baseDir: string,
  rawTarget: string,
  options?: { stripQueryHash?: boolean },
): string[] {
  if (!rawTarget) return [];
  const clean = options?.stripQueryHash ? rawTarget.split(/[?#]/)[0] : rawTarget;
  if (!clean) return [];
  return resolveDirectPreviewTarget(clean) ?? resolveRelativePreviewCandidates(baseDir, clean);
}

/** True when an HTTP lookup failed because the candidate path does not exist. */
export function isNotFoundError(error: unknown): boolean {
  return isAxiosError(error) && error.response?.status === 404;
}

/**
 * Pick the first existing path from `candidates`, trying file-relative first
 * and falling back to repo-relative only when `probe` reports a 404 (or rejects
 * for a missing file). Skips probing whenever there is at most one candidate.
 */
export async function pickFirstExistingPreviewPath(
  candidates: readonly string[],
  probe: (candidate: string) => Promise<unknown>,
): Promise<string | null> {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];
  for (let index = 0; index < candidates.length - 1; index++) {
    const candidate = candidates[index];
    try {
      await probe(candidate);
      return candidate;
    } catch (error) {
      if (!isNotFoundError(error)) return candidate;
    }
  }
  return candidates[candidates.length - 1];
}
