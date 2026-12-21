import type { VisualLibrary } from "./visual-document";
import { isListedIcon, pickIcons, type VisualIconTable } from "./visual-icons";

/**
 * Sources inlined into HTML visuals, loaded on first use. The frame is offline
 * and runs at an opaque origin, so it can fetch nothing itself: libraries, the
 * Inter font and the icon shapes travel inside the document. `visual-lib:*`
 * are virtual modules (electron.vite.config.ts) holding the prebuilt bundles
 * as text, except `visual-lib:lucide`, a table of icon shapes
 * (electron/visual-lucide-icons.ts).
 */
const LIBRARY_LOADERS: Record<VisualLibrary, () => Promise<{ default: string }>> = {
  d3: () => import("visual-lib:d3"),
  "chart.js": () => import("visual-lib:chart.js"),
  diagram: () => import("visual-lib:diagram"),
};

/** One load per key, shared by every visual; a failed load is retried by the next caller. */
function retryableCache<T>(): (key: string, load: () => Promise<T>) => Promise<T> {
  const cache = new Map<string, Promise<T>>();
  return (key, load) => {
    const cached = cache.get(key);
    if (cached) return cached;
    const pending = load();
    // A failed chunk load must be retryable, not cached forever. The caller
    // still gets (and reports) the rejection.
    pending.catch(() => {
      if (cache.get(key) === pending) cache.delete(key);
    });
    cache.set(key, pending);
    return pending;
  };
}

const sources = retryableCache<string>();
const iconTables = retryableCache<VisualIconTable>();

const loadSource = (key: string, load: () => Promise<{ default: string }>) =>
  sources(key, () => load().then((module) => module.default));

/** The smallest table that can hold `names`: none, the skill's list, or all of Lucide. */
function loadIconTable(names: readonly string[]): Promise<VisualIconTable> {
  if (names.length === 0) return Promise.resolve({});
  if (names.every(isListedIcon)) {
    return iconTables("listed", () =>
      import("./visual-icon-data").then((data) => data.VISUAL_ICON_TABLE),
    );
  }
  return iconTables("lucide", () => import("visual-lib:lucide").then((module) => module.default));
}

interface VisualAssets {
  fontDataUrl: string;
  libraries: Partial<Record<VisualLibrary, string>>;
  /** Only the shapes of the icons asked for. */
  icons: VisualIconTable;
}

/** The font, the `libraries` and the `icons` a visual needs; nothing for icons it does not name. */
export async function loadVisualAssets(
  libraryNames: readonly VisualLibrary[],
  iconNames: readonly string[],
): Promise<VisualAssets> {
  const [fontDataUrl, iconTable, ...libraryTexts] = await Promise.all([
    loadSource(
      "font:inter",
      () => import("@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?inline"),
    ),
    loadIconTable(iconNames),
    ...libraryNames.map((name) => loadSource(`lib:${name}`, LIBRARY_LOADERS[name])),
  ]);
  const libraries: Partial<Record<VisualLibrary, string>> = {};
  libraryNames.forEach((name, index) => {
    libraries[name] = libraryTexts[index];
  });
  return { fontDataUrl, libraries, icons: pickIcons(iconNames, iconTable) };
}
