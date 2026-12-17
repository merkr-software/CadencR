import { parseAgentFileHref } from "@/components/prompt-editor/file-reference";
import { fileUriToPath, isFileUri } from "@/lib/lsp/file-uri";
import { WINDOWS_DRIVE_PREFIX } from "@/lib/relative-path";

/**
 * rehype plugins that carry agent file links (`[x](foo.ts:42)`,
 * `[x](file:///abs/x.rs)`, `[x](C:/x.rs)`) through `rehype-sanitize`.
 *
 * Its protocol check reads whatever precedes a first `:` that comes before any
 * `/`, `?`, or `#` as a URL scheme, so `foo.ts:` / `file:` / `C:` fail the
 * allowlist and the whole `href` is dropped — every such link went dead in any
 * message containing a `<`. `protect…` wraps those hrefs in an allowlisted
 * scheme before the sanitize pass and `restore…` unwraps them right after.
 */

export const AGENT_FILE_HREF_SCHEME = "cadencr-agent-file";
const PREFIX = `${AGENT_FILE_HREF_SCHEME}:`;

/** The slice of a hast tree these plugins (and the markdown overrides) touch. */
export interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

/**
 * Only exact file links pass: a parsed path with any other colon left in it
 * (`vbscript:run/x.rs` "has a slash") must still face the allowlist.
 */
function isSmugglableFileHref(href: string): boolean {
  if (isFileUri(href.trim())) return parseAgentFileHref(href) !== null;
  const path = parseAgentFileHref(href)?.path;
  return path !== undefined && !path.replace(WINDOWS_DRIVE_PREFIX, "").includes(":");
}

function isSmugglableImageSrc(src: string): boolean {
  const trimmed = src.trim();
  return isFileUri(trimmed) && fileUriToPath(trimmed.split(/[?#]/)[0]) !== null;
}

/** `rewrite` returns the new attr value, `null` to drop it, or `undefined` to keep it. */
function rewriteFileAttrs(
  node: HastNode,
  rewriteHref: (href: string) => string | null | undefined,
  rewriteImgSrc: (src: string) => string | null | undefined,
): void {
  if (node.type === "element" && node.properties) {
    if (node.tagName === "a" && typeof node.properties.href === "string") {
      const next = rewriteHref(node.properties.href);
      if (next === null) delete node.properties.href;
      else if (next !== undefined) node.properties.href = next;
    } else if (node.tagName === "img" && typeof node.properties.src === "string") {
      const next = rewriteImgSrc(node.properties.src);
      if (next === null) delete node.properties.src;
      else if (next !== undefined) node.properties.src = next;
    }
  }
  node.children?.forEach((child) => rewriteFileAttrs(child, rewriteHref, rewriteImgSrc));
}

export function protectAgentFileHrefs() {
  return (tree: HastNode): void =>
    rewriteFileAttrs(
      tree,
      (href) => (isSmugglableFileHref(href) ? PREFIX + encodeURIComponent(href) : undefined),
      (src) => (isSmugglableImageSrc(src) ? PREFIX + encodeURIComponent(src) : undefined),
    );
}

/**
 * Raw HTML can spell the envelope itself (`cadencr-agent-file:javascript%3A…`),
 * and the allowlist lets it through — so only a payload that is still a valid
 * file link/image URI gets unwrapped; anything else loses its attribute.
 */
export function restoreAgentFileHrefs() {
  return (tree: HastNode): void =>
    rewriteFileAttrs(
      tree,
      (href) => {
        if (!href.startsWith(PREFIX)) return undefined;
        const original = decodeEnvelope(href.slice(PREFIX.length));
        return original !== null && isSmugglableFileHref(original) ? original : null;
      },
      (src) => {
        if (!src.startsWith(PREFIX)) return undefined;
        const original = decodeEnvelope(src.slice(PREFIX.length));
        return original !== null && isSmugglableImageSrc(original) ? original : null;
      },
    );
}

function decodeEnvelope(payload: string): string | null {
  try {
    return decodeURIComponent(payload);
  } catch {
    // Malformed escapes can only come from a hand-written envelope: not a link.
    return null;
  }
}
