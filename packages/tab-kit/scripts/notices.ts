import { readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";

const MARKER = `${sep}node_modules${sep}`;

/** The package a bundled module comes from; `null` for this workspace's own code. */
export function packageRoot(file: string): string | null {
  const at = file.lastIndexOf(MARKER);
  if (at === -1) return null;
  const parts = file.slice(at + MARKER.length).split(sep);
  const depth = parts[0]?.startsWith("@") ? 2 : 1;
  return file.slice(0, at + MARKER.length) + parts.slice(0, depth).join(sep);
}

interface Package {
  /** `name@version`. */
  id: string;
  license: string;
  copyright: string[];
  /** What it may be used under, without whose it is. */
  terms: string;
}

const COPYRIGHT = /^\s*(?:portions\s+)?(?:copyright\s+)?(?:\(c\)|©|copyright\s+\d{4})/i;
const TITLE = /^\s*(?:the\s+)?(?:mit|isc|bsd)[\w\s-]*licen[cs]e\s*(?:\([\w\s-]+\))?\s*$/im;

export function readPackage(root: string): Package {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    name: string;
    version: string;
    license?: string;
    author?: string | { name?: string };
    repository?: string | { url?: string };
  };
  const id = `${pkg.name}@${pkg.version}`;
  const license = pkg.license ?? "license not declared";
  const file = readdirSync(root).find((entry) => /^licen[cs]e(\.(md|txt))?$/i.test(entry));
  if (!file) {
    // Some packages declare their license only in package.json.
    const author = typeof pkg.author === "string" ? pkg.author : pkg.author?.name;
    const repository = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
    const source = repository ?? `https://www.npmjs.com/package/${pkg.name}`;
    return {
      id,
      license,
      copyright: [`Author: ${author ?? "unknown"}. Source: ${source}`],
      terms: "These packages ship no license text.",
    };
  }
  const lines = readFileSync(join(root, file), "utf8").trim().split(/\r?\n/);
  return {
    id,
    license,
    copyright: lines.filter((line) => COPYRIGHT.test(line)).map((line) => line.trim()),
    terms: lines
      .filter((line) => !COPYRIGHT.test(line))
      .join("\n")
      .trim(),
  };
}

/** Two copies of a license differ by their title and line breaks, not by what they say. */
const sameTerms = ({ license, terms }: Package): string =>
  `${license} ${terms.replace(TITLE, "").replace(/\s+/g, " ").trim()}`;

/** Every package with its copyright, then the license text they share, once. */
export function notices(packages: Package[]): string {
  const groups = new Map<string, Package[]>();
  for (const one of [...packages].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const terms = sameTerms(one);
    groups.set(terms, [...(groups.get(terms) ?? []), one]);
  }
  return [...groups.values()]
    .map((group) => {
      const [first] = group;
      const names = group.map(({ id, copyright }) =>
        [`- ${id}`, ...copyright.map((line) => `  ${line}`)].join("\n"),
      );
      return `## ${first?.license}\n\n${names.join("\n")}\n\n${first?.terms}\n`;
    })
    .join("\n");
}

/** The packages a notice file lists, as `name@version`. */
export const listedIn = (file: string): Set<string> =>
  new Set([...file.matchAll(/^- (\S+@\S+)$/gm)].map((match) => match[1] ?? ""));
