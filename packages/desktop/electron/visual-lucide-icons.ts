import type { Plugin } from "vite";
import { iconTableFromModules, type VisualIconTable } from "../src/lib/visuals/visual-icons";

const MODULE_ID = "visual-lib:lucide";
const RESOLVED_ID = `\0${MODULE_ID}`;

/**
 * The shapes of every Lucide icon, under its name and each former name
 * (`layout` is today's `panels-top-left`), React-free.
 */
export async function lucideIconTable(): Promise<VisualIconTable> {
  const { default: imports } = await import("lucide-react/dynamicIconImports");
  const modules = await Promise.all(
    Object.entries(imports).map(async ([name, load]) => [name, await load()] as const),
  );
  return iconTableFromModules(Object.fromEntries(modules));
}

/**
 * `visual-lib:lucide`: that table as one lazy module, for the visuals that name
 * an icon outside the kit's own list (`src/lib/visuals/visual-assets.ts`).
 * Built here because importing Lucide's own map in the app emits one chunk per
 * icon.
 */
export function visualLucideIconsPlugin(): Plugin {
  return {
    name: "cadencr-visual-lucide-icons",
    enforce: "pre",
    resolveId: (id) => (id === MODULE_ID ? RESOLVED_ID : null),
    async load(id) {
      if (id !== RESOLVED_ID) return null;
      const json = JSON.stringify(await lucideIconTable());
      return `export default JSON.parse(${JSON.stringify(json)});`;
    },
  };
}
