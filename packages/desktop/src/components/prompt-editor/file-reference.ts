import { getFileName } from "@/lib/file-language";
import { fileUriToPath, isFileUri } from "@/lib/lsp/file-uri";

/**
 * Detects `path/to/file.ext`, `path/to/file.ext:LINE`, and
 * `path/to/file.ext:LINE:COL` patterns in prose text, and builds/parses the
 * `cadencr-file:` link href that carries them through markdown — the same
 * shape of module as `conversation-reference.ts`'s `cadencr-conversation:`
 * scheme, for the same reason: a custom URL scheme survives markdown link
 * parsing without inventing a second rendering path.
 */

// Extensions and extensionless well-known filenames considered plausible file
// references. Covers source code, configs, logs/patches, previewable documents,
// images, drawings, and archives referenced by coding agents.
const KNOWN_EXTENSIONS = new Set([
  // JavaScript / TypeScript / Web
  "ts",
  "tsx",
  "mts",
  "cts",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "vue",
  "svelte",
  "astro",
  "html",
  "htm",
  "css",
  "scss",
  "sass",
  "less",
  // Systems / Backend / Mobile / Scripting
  "rs",
  "go",
  "py",
  "pyi",
  "rb",
  "java",
  "kt",
  "kts",
  "swift",
  "c",
  "h",
  "hpp",
  "hxx",
  "cpp",
  "cc",
  "cxx",
  "cs",
  "fs",
  "fsx",
  "php",
  "scala",
  "zig",
  "lua",
  "ex",
  "exs",
  "erl",
  "hrl",
  "hs",
  "ml",
  "mli",
  "r",
  "dart",
  "groovy",
  "gradle",
  "nim",
  "elm",
  "clj",
  "cljs",
  "edn",
  "sol",
  "sh",
  "bash",
  "zsh",
  "fish",
  "ps1",
  "bat",
  "cmd",
  // Data / Config / Infra / Build
  "json",
  "jsonc",
  "jsonl",
  "ndjson",
  "yaml",
  "yml",
  "toml",
  "xml",
  "ini",
  "cfg",
  "conf",
  "properties",
  "lock",
  "env",
  "sql",
  "graphql",
  "gql",
  "proto",
  "prisma",
  "tf",
  "tfvars",
  "hcl",
  "nix",
  "cmake",
  "mk",
  "plist",
  "xcconfig",
  "entitlements",
  "ron",
  "wgsl",
  "glsl",
  "vert",
  "frag",
  "sum",
  "mod",
  "work",
  "csproj",
  "sln",
  "service",
  "socket",
  "timer",
  "desktop",
  "pem",
  "crt",
  "pub",
  // Docs / Logs / Diffs / Text
  "md",
  "mdx",
  "txt",
  "rst",
  "adoc",
  "org",
  "tex",
  "bib",
  "rtf",
  "log",
  "patch",
  "diff",
  "paths",
  "out",
  "err",
  "snap",
  "map",
  "ipynb",
  "spec",
  // Previewable documents
  "pdf",
  "docx",
  "xlsx",
  "pptx",
  "csv",
  "tsv",
  // Images & Diagrams
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "ico",
  "avif",
  "svg",
  "excalidraw",
  // Archives & packages
  "zip",
  "gz",
  "tgz",
  "tar",
  "dmg",
  "bz2",
  "xz",
  "7z",
  "wasm",
  "wat",
  // Extensionless well-known names & dotfiles (basename without leading dot)
  "dockerfile",
  "containerfile",
  "makefile",
  "justfile",
  "rakefile",
  "gemfile",
  "podfile",
  "brewfile",
  "procfile",
  "vagrantfile",
  "license",
  "changelog",
  "sha256sums",
  "md5sums",
  "codeowners",
  "gitignore",
  "gitattributes",
  "dockerignore",
  "editorconfig",
  "npmrc",
  "nvmrc",
  "prettierrc",
  "eslintrc",
  "babelrc",
  "browserslistrc",
  "zshrc",
  "bashrc",
  "profile",
  "htaccess",
]);

/**
 * Extensions that collide with ordinary prose, domains (`example.org`), or code
 * expressions (`console.log`, `items.map`, `process.env`, `auth.service`) when
 * written bare without a directory slash. Still matched in prose when qualified
 * with a path separator (`logs/build.log`, `/tmp/foo.log`, `src/main.c`) and in
 * explicit Markdown links (`[build.log](build.log)`).
 */
const REQUIRE_SLASH_IN_PROSE = new Set([
  "c",
  "desktop",
  "env",
  "err",
  "h",
  "log",
  "map",
  "mod",
  "org",
  "out",
  "paths",
  "profile",
  "pub",
  "r",
  "service",
  "snap",
  "socket",
  "spec",
  "sum",
  "timer",
  "work",
]);

/** Dotfiles whose trailing suffix may vary (e.g. `.env.local`, `.env.production`). */
const DOTFILE_PREFIX =
  /^\.(?:env|eslintrc|prettierrc|babelrc|gitignore|dockerignore)(?:\.[\w.-]+)?$/i;

// Prose path matcher: supports multi-dot filenames (`foo.test.ts`), hidden
// directories (`.claude/rules/a.md`), `./` / `../` / `~/` / absolute paths,
// `@` in package/patch filenames (`patches/pkg@1.0.patch`), `:line[:col][-end]`
// and `#Lline[Ccol][-Lend]`. Includes `+` in the lookbehind so non-matching
// base64/PEM blobs fail in linear time instead of O(N²).
const FILE_REFERENCE_PATTERN =
  /(?<![\w./@~+-])((?:(?:~|\.\.?|\/[\w.@+-]+)\/|(?:\.?[\w@+-][\w.@+-]*\/))*\.?[\w@+-](?:[\w.@+-]*[\w@+-])?\.([A-Za-z][A-Za-z0-9]{0,11}))(?:#[Ll](\d+)(?:[Cc:](\d+))?(?:-[Ll]?\d+(?:[Cc:]\d+)?)?|:(\d+)(?::(\d+))?(?:-\d+(?::\d+)?)?)?(?![\w/-]|\.\w)/g;

export interface FileReferenceMatch {
  path: string;
  line?: number;
  col?: number;
  start: number;
  end: number;
}

function isInsideUrlToken(text: string, matchIndex: number): boolean {
  let start = matchIndex;
  while (start > 0 && !/\s/.test(text[start - 1])) start--;
  if (start === matchIndex) return false;
  const tokenPrefix = text.slice(start, matchIndex);
  return /:\/\//.test(tokenPrefix) || /(?:^|[("'[`])[\w.-]+:(?:\d+\/)?$/.test(tokenPrefix);
}

export function parseFileReferences(text: string): FileReferenceMatch[] {
  if (!text.includes(".")) return [];
  const matches: FileReferenceMatch[] = [];
  for (const match of text.matchAll(FILE_REFERENCE_PATTERN)) {
    if (match.index == null) continue;
    const [full, path, extension, hashLine, hashCol, colonLine, colonCol] = match;
    const ext = extension.toLowerCase();
    if (!KNOWN_EXTENSIONS.has(ext)) continue;
    const hasSlash = path.includes("/");
    if (!hasSlash && REQUIRE_SLASH_IN_PROSE.has(ext)) continue;
    // Avoid turning emails (`dev@team.rs`) or malformed double-dot tokens (`foo..ts`) into links.
    if ((!hasSlash && path.includes("@")) || /\.{2,}(?!\/)/.test(path)) continue;
    if (/^www\./i.test(path)) continue;
    if (isInsideUrlToken(text, match.index)) continue;

    const pos = filePosition(hashLine ?? colonLine, hashCol ?? colonCol);
    matches.push({
      path,
      line: pos.line,
      col: pos.col,
      start: match.index,
      end: match.index + full.length,
    });
  }
  return matches;
}

const FILE_HREF_SCHEME = "cadencr-file";

export function fileReferenceHref(path: string, line?: number, col?: number): string {
  const params = new URLSearchParams();
  if (line !== undefined) params.set("line", String(line));
  if (col !== undefined) params.set("col", String(col));
  const query = params.toString();
  return `${FILE_HREF_SCHEME}:${encodeURIComponent(path)}${query ? `?${query}` : ""}`;
}

export interface ParsedFileReferenceHref {
  path: string;
  line?: number;
  col?: number;
}

export function parseFileReferenceHref(href: string): ParsedFileReferenceHref | null {
  if (!href.startsWith(`${FILE_HREF_SCHEME}:`)) return null;
  const rest = href.slice(FILE_HREF_SCHEME.length + 1);
  const [encodedPath, query] = rest.split("?");
  if (!encodedPath) return null;

  let path: string;
  try {
    path = decodeURIComponent(encodedPath);
  } catch {
    return null;
  }

  const params = new URLSearchParams(query ?? "");
  return { path, ...filePosition(params.get("line"), params.get("col")) };
}

/**
 * `line`/`col` kept only as positive integers, a column only with its line:
 * `?line=` or `:0` name no position, and would print as `path:NaN`.
 */
function filePosition(
  lineRaw: string | null | undefined,
  colRaw: string | null | undefined,
): { line?: number; col?: number } {
  const line = positiveInt(lineRaw);
  if (line === undefined) return {};
  const col = positiveInt(colRaw);
  return col === undefined ? { line } : { line, col };
}

function positiveInt(raw: string | null | undefined): number | undefined {
  if (raw === null || raw === undefined || raw === "") return undefined;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

/** `scheme:` prefixes that are never file paths, even without `//`. */
const NON_FILE_SCHEME = /^(?:[a-z][a-z0-9+.-]*:\/\/|mailto:|tel:|data:|javascript:|cadencr-)/i;
/** `localhost:5173/x`: a web address the author forgot to prefix. */
const HOST_PORT = /^[\w.-]+:\d+\//;
/** `:line`, `:line:col`, `:line-endLine` or `:line:col-endLine:endCol` suffix. */
const COLON_POSITION = /^(.*?):(\d+)(?::(\d+))?(?:-\d+(?::\d+)?)?$/;
/** GitHub-style `#L42`, `#L42C7`, `#L42:7`, `#L42-L50`, `#L42C7-L50C12` (case-insensitive). */
const HASH_LINE_ANCHOR = /^L(\d+)(?:(?:C|:)(\d+))?(?:-L?\d+(?:(?:C|:)\d+)?)?$/i;
/**
 * Local filesystem roots that cannot be web routes (unlike `/api/agents/x`), so
 * explicit markdown links targeting them open regardless of extension (e.g.
 * mktemp files, extensionless `SHA256SUMS`, or directories).
 */
const UNAMBIGUOUS_LOCAL_FS_PATH =
  /^(?:~\/|[A-Za-z]:[\\/]|\/(?:Users|home|tmp|private|var|etc|opt|usr|nix|run|media|Volumes|Applications|Library|mnt|srv|root)\/)/;

export function isUnambiguousLocalFsPath(path: string): boolean {
  return UNAMBIGUOUS_LOCAL_FS_PATH.test(path);
}

function splitFragment(raw: string): { base: string; fragment?: string } {
  const hashIndex = raw.indexOf("#");
  if (hashIndex === -1) return { base: raw };
  return { base: raw.slice(0, hashIndex), fragment: raw.slice(hashIndex + 1) };
}

function decodePathPart(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * The plain markdown file links agents write — `[foo.ts](src/foo.ts:42)`,
 * `[foo.ts](src/foo.ts#L42)`, `[x](/abs/x.rs)`, `[x](file:///abs/x.rs)`,
 * `[docs](README.md#section)` — so clicking one opens the file like a
 * `cadencr-file:` link does. Anything that looks like a web or app URL is left
 * to the regular link router.
 */
export function parseAgentFileHref(href: string): ParsedFileReferenceHref | null {
  const raw = href.trim();
  const fileUri = isFileUri(raw);
  if (!fileUri && (NON_FILE_SCHEME.test(raw) || HOST_PORT.test(raw) || /^[#?]/.test(raw))) {
    return null;
  }

  // Split `#fragment` before percent-decoding so `%23` in a filename stays part
  // of the path while `#L42` or `#section` is parsed cleanly.
  const { base, fragment } = splitFragment(raw);
  if (base.includes("?")) return null;
  const decoded = fileUri ? fileUriToPath(base) : decodePathPart(base);
  if (!decoded) return null;

  const hashMatch = fragment ? HASH_LINE_ANCHOR.exec(fragment) : null;
  const colonMatch = hashMatch ? null : COLON_POSITION.exec(decoded);
  const path = colonMatch ? colonMatch[1] : decoded;
  if (!looksLikeFilePath(path, fileUri)) return null;

  const lineRaw = hashMatch?.[1] ?? colonMatch?.[2];
  const colRaw = hashMatch?.[2] ?? colonMatch?.[3];
  return { path, ...filePosition(lineRaw, colRaw) };
}

/**
 * A file (or unambiguous local filesystem path), not prose, a domain, or an app
 * route: a `file://` URI, a local filesystem root (`/Users/…`, `/tmp/…`, `~/…`,
 * `C:\…`), a dotfile (`.env.local`, `.gitignore`), or a path whose last segment
 * has a known extension (`Makefile`-style names count as their own extension).
 */
function looksLikeFilePath(path: string, fileUri: boolean): boolean {
  if (path.length === 0 || /^www\./i.test(path)) return false;
  if (fileUri) return true;
  if (UNAMBIGUOUS_LOCAL_FS_PATH.test(path)) return true;
  if (path.endsWith("/") || path.endsWith("\\")) return false;

  const name = getFileName(path);
  if (DOTFILE_PREFIX.test(name)) return true;
  const extension = /\.([A-Za-z0-9]+)$/.exec(name)?.[1] ?? name;
  return KNOWN_EXTENSIONS.has(extension.toLowerCase());
}
