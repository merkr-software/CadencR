import { SourceMap, type SourceMapPayload } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

import { scriptFileName, type LoadedScript, type LoadedScripts } from "./loaded-scripts";
import { changedSince } from "./workspace-file";

/** A place in an original file, as the page's source map tells it. */
export interface OriginalPosition {
  /** Absolute path claimed by the script; nothing has checked it yet. */
  file: string;
  /** The file's text when the page loaded it. */
  content: string;
  /** 0-based. */
  line: number;
  /** 0-based. */
  column: number;
  /**
   * When the page loaded the script (epoch ms), for a map read separately: it
   * may be newer than the script. `null` for a map inside the script.
   */
  loadedAt: number | null;
  /**
   * The map was read separately and a file it covers changed in between: this
   * place may be the one of other code.
   */
  outdated: boolean;
}

const mapSchema = z.object({
  version: z.number(),
  sources: z.array(z.string().nullable()),
  sourcesContent: z.array(z.string().nullable()).optional(),
  names: z.array(z.string()).default([]),
  mappings: z.string(),
  sourceRoot: z.string().nullish(),
});
const offsetSchema = z.object({ line: z.number().int().min(0), column: z.number().int().min(0) });
const fileMapSchema = z.union([
  mapSchema,
  z.object({ sections: z.array(z.object({ offset: offsetSchema, map: mapSchema })) }),
]);
const entrySchema = z.object({
  generatedLine: z.number(),
  originalSource: z.string(),
  originalLine: z.number(),
  originalColumn: z.number(),
});

type FlatMap = z.infer<typeof mapSchema>;
interface MapSection {
  line: number;
  column: number;
  map: FlatMap;
  parsed?: SourceMap;
}
interface ScriptMap {
  sections: MapSection[];
  loadedAt: number | null;
  outdated: boolean;
}

/**
 * How much of the maps one selection decodes, in characters. Each pair of them
 * can cost a hundred bytes of memory, and decoding holds the whole app.
 */
const MAX_MAPPINGS = 4_000_000;
const MAP_COMMENT = "//# sourceMappingURL=";
const INLINE_MAP = /^data:application\/json(?:;charset=[\w-]+)?(;base64)?,/;

/** Finds original positions, reading each script's source map once. */
export class ScriptPositions {
  private readonly maps = new Map<string, Promise<ScriptMap | null>>();
  private undecoded = MAX_MAPPINGS;

  constructor(
    readonly scripts: LoadedScripts,
    private readonly checkout: string,
  ) {}

  /** `line` and `column` are 1-based, as in a stack trace. */
  async original(
    script: LoadedScript,
    line: number,
    column: number,
  ): Promise<OriginalPosition | null> {
    const map = await this.mapOf(script);
    const section = map?.sections.findLast(
      (s) => s.line < line - 1 || (s.line === line - 1 && s.column <= column - 1),
    );
    if (!map || !section) return null;
    const relativeLine = line - 1 - section.line;
    const relativeColumn = column - 1 - (relativeLine === 0 ? section.column : 0);
    if (!section.parsed) {
      this.undecoded -= section.map.mappings.length;
      if (this.undecoded < 0) return null;
      section.parsed = new SourceMap(payload(section.map));
    }
    const entry = entrySchema.safeParse(
      section.parsed.findEntry(relativeLine, relativeColumn),
    ).data;
    // Without a mapping on this very line, the entry is some earlier code's.
    if (!entry || entry.generatedLine !== relativeLine) return null;
    const content = section.map.sourcesContent?.[section.map.sources.indexOf(entry.originalSource)];
    const text = await this.scripts.text(script);
    const file = text === null ? null : absoluteSource(entry.originalSource, script.url, text);
    if (!file || content == null) return null;
    return {
      file,
      content,
      line: entry.originalLine,
      column: entry.originalColumn,
      loadedAt: map.loadedAt,
      outdated: map.outdated,
    };
  }

  /** The text of `file` as the page loaded it, from the newest script built from it. */
  async loadedContent(file: string): Promise<{ content: string; loadedAt: number | null } | null> {
    const name = path.basename(file);
    for (const script of await this.scriptsNaming(file)) {
      const map = await this.mapOf(script);
      for (const { map: flat } of map?.sections ?? []) {
        const index = flat.sources.findIndex((source) => source && scriptFileName(source) === name);
        const content = flat.sourcesContent?.[index];
        if (map && content != null) return { content, loadedAt: map.loadedAt };
      }
    }
    return null;
  }

  /** Scripts named like `file` whose code gives its full path. */
  async scriptsNaming(file: string): Promise<LoadedScript[]> {
    const literal = JSON.stringify(file);
    const found: LoadedScript[] = [];
    for (const script of this.scripts.byFileName(path.basename(file))) {
      if ((await this.scripts.text(script))?.includes(literal)) found.push(script);
    }
    return found;
  }

  private mapOf(script: LoadedScript): Promise<ScriptMap | null> {
    let map = this.maps.get(script.id);
    if (!map) {
      map = this.readMap(script);
      this.maps.set(script.id, map);
    }
    return map;
  }

  private async readMap(script: LoadedScript): Promise<ScriptMap | null> {
    const text = await this.scripts.text(script);
    const start = text?.lastIndexOf(MAP_COMMENT) ?? -1;
    if (!text || start < 0) return null;
    const url = /^\S+/.exec(text.slice(start + MAP_COMMENT.length))?.[0];
    if (!url) return null;
    const inline = INLINE_MAP.exec(url);
    if (inline) {
      const body = url.slice(inline[0].length);
      return parseMap(inline[1] ? Buffer.from(body, "base64").toString("utf8") : body, null);
    }
    if (url.startsWith("data:")) return null;
    const external = await this.scripts.externalMap(script, url);
    const map = external && parseMap(external.text, external.loadedAt);
    if (!map || !external) return null;
    const files = map.sections.flatMap(({ map: { sources } }) =>
      sources.flatMap((source) => (source?.startsWith("file://") && filePath(source)) || []),
    );
    return { ...map, outdated: await changedSince(this.checkout, files, external.loadedAt) };
  }
}

function payload(map: FlatMap): SourceMapPayload {
  return {
    file: "",
    version: map.version,
    sources: map.sources.map((source) => source ?? ""),
    sourcesContent: [],
    names: map.names,
    mappings: map.mappings,
    sourceRoot: "",
  };
}

function parseMap(json: string, loadedAt: number | null): ScriptMap | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null; // not a source map: the page has nothing to say here
  }
  const map = fileMapSchema.safeParse(raw).data;
  if (!map) return null;
  if (!("sections" in map))
    return { sections: [{ line: 0, column: 0, map }], loadedAt, outdated: false };
  return {
    sections: map.sections.map(({ offset, map: section }) => ({ ...offset, map: section })),
    loadedAt,
    outdated: false,
  };
}

/** The strings in `code` that are absolute paths ending in `/name`. */
function pathLiterals(code: string, name: string): Set<string> {
  const found = new Set<string>();
  const end = `/${name}"`;
  for (let at = code.indexOf(end); at >= 0; at = code.indexOf(end, at + 1)) {
    const start = code.lastIndexOf('"', at);
    const literal = code.slice(start, at + end.length);
    if (!literal.startsWith('"/') || literal.length > 4096 || literal.includes("\n")) continue;
    found.add(literal.slice(1, -1));
  }
  return found;
}

function decodedPath(url: string): string {
  const pathname = URL.parse(url)?.pathname ?? "";
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname; // a stray `%`: the path as it is written
  }
}

function filePath(url: string): string | null {
  try {
    return fileURLToPath(url);
  } catch {
    return null; // a host or an encoding no local file has
  }
}

/**
 * The full path of a source map's `source`. Bundlers write it relative to a
 * folder the page does not know, but development builds also carry the full
 * path in their code, for React's and Vue's own warnings.
 */
function absoluteSource(source: string, scriptUrl: string, code: string): string | null {
  if (source.startsWith("file://")) return filePath(source);
  const name = scriptFileName(source);
  if (!name) return null;
  const served = decodedPath(scriptUrl);
  const literals = pathLiterals(code, name);
  literals.delete(served); // its address on the server, for hot updates
  if (literals.size > 0) {
    if (literals.size === 1) return [...literals][0];
    const tail = `/${source.replace(/[?#].*$/s, "").replace(/^(?:[\w-]+:\/\/[^/]*\/)?(?:\.{0,2}\/)*/, "")}`;
    const matching = [...literals].filter((literal) => literal.endsWith(tail));
    return matching.length === 1 ? matching[0] : null;
  }
  if (!served.startsWith("/@fs/") || /^[\w-]+:/.test(source)) return null;
  // Vite serves files outside its root under their full path.
  return path.resolve(path.dirname(served.slice("/@fs".length)), source);
}
