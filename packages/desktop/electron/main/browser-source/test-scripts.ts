import { ScriptPositions } from "./script-positions";
import { scriptFileName, type LoadedScript, type LoadedScripts } from "./loaded-scripts";

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function vlq(value: number): string {
  let rest = value < 0 ? (-value << 1) | 1 : value << 1;
  let text = "";
  do {
    const digit = rest & 31;
    rest >>>= 5;
    text += BASE64[digit | (rest > 0 ? 32 : 0)];
  } while (rest > 0);
  return text;
}

/** 0-based `[generated line, generated column, source line, source column]`. */
export type Mapping = [number, number, number, number];

export function sourceMap(source: string, content: string, mappings: Mapping[]): string {
  const lines: string[][] = [];
  let [sourceLine, sourceColumn] = [0, 0];
  for (const [line, column, toLine, toColumn] of mappings) {
    while (lines.length <= line) lines.push([]);
    lines[line].push(
      vlq(column) + vlq(0) + vlq(toLine - sourceLine) + vlq(toColumn - sourceColumn),
    );
    [sourceLine, sourceColumn] = [toLine, toColumn];
  }
  return JSON.stringify({
    version: 3,
    sources: [source],
    sourcesContent: [content],
    names: [],
    mappings: lines.map((line) => line.join(",")).join(";"),
  });
}

export function inlineMap(map: string): string {
  const body = Buffer.from(map).toString("base64");
  return `\n//# sourceMappingURL=data:application/json;base64,${body}`;
}

/** The scripts of a page, by address, without a browser. */
export function loadedScripts(
  texts: Record<string, string>,
  externalMap: LoadedScripts["externalMap"] = async () => null,
  checkout = "/",
): ScriptPositions {
  const scripts: LoadedScript[] = Object.keys(texts).map((url) => ({
    id: url,
    url,
    length: texts[url].length,
  }));
  const loaded: LoadedScripts = {
    byUrl: (url) => scripts.filter((script) => script.url === url),
    byFileName: (name) => scripts.filter(({ url }) => scriptFileName(url) === name).reverse(),
    text: async ({ url }) => texts[url],
    externalMap,
  };
  return new ScriptPositions(loaded, checkout);
}
