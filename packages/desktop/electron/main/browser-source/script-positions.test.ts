import { expect, it } from "vitest";

import { inlineMap, loadedScripts } from "./test-scripts";

const FILE = "/project/App.tsx";

function script(mappings: string): string {
  const map = { version: 3, sources: ["App.tsx"], sourcesContent: ["<p />"], names: [], mappings };
  return `jsx("${FILE}")${inlineMap(JSON.stringify(map))}`;
}

it("decodes a bounded amount of maps, however many a page has", async () => {
  const large = "AAAA" + ",A".repeat(900_000);
  const texts: Record<string, string> = { "http://localhost/small.js": script("AAAA") };
  for (let i = 0; i < 6; i++) texts[`http://localhost/${i}.js`] = script(large);
  const positions = loadedScripts(texts);
  const found: boolean[] = [];
  for (const url of Object.keys(texts)) {
    const [loaded] = positions.scripts.byUrl(url);
    found.push((await positions.original(loaded, 1, 1))?.file === FILE);
  }
  expect(found).toEqual([true, true, true, false, false, false, false]);
});
