/** Matches a Windows drive prefix (`C:/…` or `C:\…`). */
export const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:[\\/]/;

export function isAbsolutePath(filePath: string): boolean {
  return filePath.startsWith("/") || WINDOWS_DRIVE_PREFIX.test(filePath);
}

/** Normalize POSIX `.` and `..` segments across `baseDir` and `target`. */
export function normalizePosixPath(
  baseDir: string,
  target: string,
  keepLeadingSlash: boolean,
): string | null {
  const stack: string[] = [];
  for (const segment of `${baseDir}/${target}`.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") stack.pop();
    else stack.push(segment);
  }
  const joined = stack.join("/");
  if (!joined) return null;
  return keepLeadingSlash ? `/${joined}` : joined;
}

/**
 * `absPath` relative to `projectRoot`, or `null` when it does not live under
 * it. Handles POSIX (`/`) and Windows (`\`) separators and trailing
 * separators on either side; the root itself is `""`.
 */
export function relativeToProject(absPath: string, projectRoot: string): string | null {
  const normalizedRoot = projectRoot.replace(/[\\/]+$/, "");
  const target = absPath.length > 1 ? absPath.replace(/[\\/]+$/, "") : absPath;
  if (target === normalizedRoot) return "";
  for (const separator of ["/", "\\"]) {
    const prefix = `${normalizedRoot}${separator}`;
    if (target.startsWith(prefix)) return target.slice(prefix.length).replace(/^[\\/]+/, "");
  }
  return null;
}
