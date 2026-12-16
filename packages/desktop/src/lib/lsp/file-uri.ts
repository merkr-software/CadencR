/**
 * Convert between absolute filesystem paths and `file://` URIs as required by
 * LSP. Centralised because LSPs are extremely picky about URI shape (trailing
 * slashes on directories, percent-encoding) and getting it wrong silently
 * breaks `textDocument/definition` results.
 */

/** @public */
export function pathToFileUri(absPath: string): string {
  // Encode each path segment so that spaces and non-ASCII characters become
  // valid URI components, but keep the leading slashes that LSP expects.
  const parts = absPath.split("/").map((seg) => encodeURIComponent(seg));
  return `file://${parts.join("/")}`;
}

export function isFileUri(value: string): boolean {
  return /^file:\/\//i.test(value);
}

/**
 * Parse a `file://` URI back to an absolute path. Returns `null` for URIs we
 * don't recognise rather than throwing — callers (cmd-click handlers) should
 * surface that as "can't navigate" rather than crash.
 *
 * @public
 */
export function fileUriToPath(uri: string): string | null {
  if (!isFileUri(uri)) return null;
  let after = uri.slice("file://".length);
  if (/^localhost\//i.test(after)) {
    after = after.slice("localhost".length);
  } else if (!after.startsWith("/")) {
    // Reject remote hosts such as `file://otherhost/share/file.ts`.
    return null;
  }
  let decoded: string;
  try {
    decoded = after
      .split("/")
      .map((seg) => decodeURIComponent(seg))
      .join("/");
  } catch {
    return null;
  }
  // Windows drive URIs serialize as `file:///C:/repo/a.ts` (or `file:///c%3A/...`);
  // strip the leading slash after decoding.
  return /^\/[A-Za-z]:[\\/]/.test(decoded) ? decoded.slice(1) : decoded;
}
