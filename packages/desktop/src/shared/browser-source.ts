/** A place in a file of the conversation's folder. */
export interface BrowserSourceLocation {
  /**
   * Relative to the conversation's folder, or absolute for a file of the same
   * checkout above it (a sibling package when the project is one package).
   */
  path: string;
  /** 1-based, or `null` when only the file is certain. */
  line: number | null;
  /** 1-based, `null` along with `line`. */
  column: number | null;
}

/** Where a picked page element comes from, checked against the files on disk. */
export interface BrowserElementSource {
  framework: "react" | "vue";
  /** The component that renders the element, when it has a plain name. */
  component?: string;
  /** Where the element itself is written; absent when a library renders it. */
  element?: BrowserSourceLocation;
  /** Where the component that renders it is used, when that says something. */
  usage?: BrowserSourceLocation;
  /** The place shown first and opened first. */
  primary: "element" | "usage";
}

export function primarySource(source: BrowserElementSource): BrowserSourceLocation | undefined {
  return source[source.primary];
}

/** The other place, when there are two. */
export function secondarySource(source: BrowserElementSource): BrowserSourceLocation | undefined {
  return source.primary === "element" ? source.usage : source.element;
}

/** `src/App.tsx:16`, or the path alone when the line is not certain. */
export function formatSourceLocation({ path, line }: BrowserSourceLocation): string {
  return line === null ? path : `${path}:${line}`;
}

export function sourceFileName({ path }: BrowserSourceLocation): string {
  return path.slice(path.lastIndexOf("/") + 1);
}
