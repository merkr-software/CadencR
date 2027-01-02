import { findJsxCall } from "./jsx-call";
import type { JsxFunction } from "./jsx-function";
import { possibleTags, readJsxFile, tagFits, type JsxTag } from "./jsx-tag";
import type { ReactNode, ReactProbe } from "./probe-schema";
import { sameLines, splitLines } from "./relocate-line";
import type { OriginalPosition } from "./script-positions";
import {
  currentLine,
  isAsLoaded,
  isReadable,
  ELSEWHERE,
  oncePerText,
  originIn,
  plainName,
  UNKNOWN,
  type ElementOrigins,
  type Located,
  type Origin,
  type Place,
  type SourceContext,
} from "./source-context";
import type { WorkspaceFile } from "./workspace-file";

interface StackFrame {
  name: string;
  url: string;
  /** 1-based. */
  line: number;
  /** 1-based. */
  column: number;
}

/** React's own caller of a component: past it, the stack is React's. */
const BOTTOM_FRAME = /react[-_]stack[-_]bottom[-_]frame/;

const jsxOf = oncePerText(readJsxFile);

function parseStack(stack: string): StackFrame[] {
  const frames: StackFrame[] = [];
  for (const text of stack.split("\n")) {
    const match = /^\s*at (?:(.*?) \()?(\S.*?):(\d+):(\d+)\)?$/.exec(text);
    if (!match) continue;
    const [, name = "", url, line, column] = match;
    frames.push({ name, url, line: Number(line), column: Number(column) });
  }
  return frames;
}

function isLibraryScript(url: string): boolean {
  // Turbopack names a chunk after the folder of its modules.
  return /\/node_modules\/|\/chunks\/(?:[\w-]+\/)*node_modules_/.test(url);
}

/** The call that created an element, as its stack tells it. */
interface JsxCall {
  /** Not through a wrapper (Emotion's `jsx`), which makes a component for the tag. */
  direct: boolean;
  /** React itself called the function that made the call: it is a component. */
  byComponent: boolean;
  /** All the functions on the way. */
  names: ReadonlySet<string>;
}

/**
 * The tag at a place the page gives, checked in the file on disk: it must be
 * able to have created `node`.
 */
async function placeOf(
  context: SourceContext,
  file: WorkspaceFile,
  position: OriginalPosition,
  node: ReactNode,
  call: JsxCall,
): Promise<Located> {
  const jsx = jsxOf(context, file.content);
  const line = currentLine(file, position);
  const { column } = position;
  const tag = jsx?.tags.find((candidate) => candidate.line === line && candidate.column === column);
  if (node.render === "returned") {
    return placeInResult(context, file, tag?.within ?? null, position, node, call);
  }

  if (line === null || !jsx) return null;
  if (!tag) return "mismatch";
  const [loaded, current] = [splitLines(position.content), splitLines(file.content)];
  if (!sameLines(loaded, current, position.line, line, tag.lines)) return null;
  // The same text can be in another function by now.
  if (tag.within && !isAsLoaded(file, position, tag.within.line, 1)) return null;
  if (call.direct && !tagFits(tag, node.name, node.props)) return "mismatch";
  if (!position.outdated) return { line, column };

  // The place may be the one of other code: no other can have made the element.
  if (!tag.scopes.some((scope) => call.names.has(scope))) return null;
  if (/\b(?:createElement|cloneElement)\b/.test(file.content)) return null;
  const newest = (await context.positions.loadedContent(position.file)) ?? position;
  if (!sameText(newest.content, file.content)) return null;
  if (!call.direct) return onlyPlace(jsx.tags);
  const fitting = jsx.tags.filter((other) => tagFits(other, node.name, node.props));
  return onlyPlace(possibleTags(fitting, node.name));
}

/**
 * React keeps the stack of the first element a component returned, not of the
 * one shown now. What the component can return in its place tells: a single
 * tag, several, or what it was given, which is written anywhere.
 */
async function placeInResult(
  context: SourceContext,
  file: WorkspaceFile,
  moved: JsxFunction | null,
  position: OriginalPosition,
  node: ReactNode,
  call: JsxCall,
): Promise<Located> {
  const maker = call.byComponent ? makerOf(context, file, position) : null;
  if (!maker) return "elsewhere";
  // The same component in the file as it is now.
  const named = jsxOf(context, file.content)?.functions.filter(({ name }) => name === maker.name);
  const isMoved = moved?.name === "" && isAsLoaded(file, position, moved.line, 1);
  const component = maker.name ? (named?.length === 1 ? named[0] : null) : isMoved ? moved : null;
  const tags = component?.results(node.index);
  if (!component || !tags) return "elsewhere";
  const newest = (await context.positions.loadedContent(position.file)) ?? position;
  if (!isAsLoaded(file, newest, component.line, component.lines)) return null;
  const made = call.direct ? possibleTags(tags, node.name) : tags;
  const fits = made.some((tag) => !call.direct || tagFits(tag, node.name, node.props));
  return fits ? onlyPlace(made) : "mismatch";
}

/**
 * The component around the element: it returned the first one itself. One that
 * only wrote it, for another to show, tells nothing of what is shown now.
 */
function makerOf(
  context: SourceContext,
  file: WorkspaceFile,
  { content, line, column, outdated }: OriginalPosition,
): JsxFunction | null {
  if (outdated || !isReadable(file, content)) return null;
  const first = jsxOf(context, content)?.tags.find(
    (tag) => tag.line === line && tag.column === column,
  );
  return first?.within?.returns(first) ? first.within : null;
}

const onlyPlace = (tags: JsxTag[]): Place | null =>
  tags.length === 1 ? { line: tags[0].line, column: tags[0].column } : null;

const sameText = (a: string, b: string): boolean =>
  a === b || splitLines(a).join("\n") === splitLines(b).join("\n");

/** Several versions of a script can be loaded: what they give must agree. */
function agreed<T>(answers: T[]): T | null {
  const [first] = answers;
  const same = answers.every((answer) => JSON.stringify(answer) === JSON.stringify(first));
  return first !== undefined && same ? first : null;
}

/** React 19: the call that created the element is on top of the stack. */
async function originFromStack(
  context: SourceContext,
  node: ReactNode,
  stack: string,
): Promise<Origin> {
  if (node.render === "first") return ELSEWHERE; // the element shown is not that one
  const frames = parseStack(stack).slice(1); // React's own `jsx` function
  const names = new Set(frames.flatMap(({ name }) => name.split(/[^\w$]+/)));
  let library = false;
  for (const [index, frame] of frames.entries()) {
    if (BOTTOM_FRAME.test(frame.name)) break;
    if (isLibraryScript(frame.url)) {
      library = true;
      continue;
    }
    const byComponent = BOTTOM_FRAME.test(frames.at(index + 1)?.name ?? "");
    const call = { direct: index === 0, byComponent, names };
    const origins: Origin[] = [];
    for (const script of context.positions.scripts.byUrl(frame.url)) {
      const position = await context.positions.original(script, frame.line, frame.column);
      if (!position) continue;
      const origin = await originIn(context, position.file, (file) =>
        placeOf(context, file, position, node, call),
      );
      if (origin.kind !== "unknown") origins.push(origin);
    }
    const origin = agreed(origins) ?? UNKNOWN;
    if (origin.kind !== "elsewhere" || node.render !== "last") return origin;
    library = true;
  }
  return library ? ELSEWHERE : UNKNOWN;
}

/**
 * React 18: the element carries a line, but with Vite it counts the code added
 * at the top of the file, and points further down than the real one. So it only
 * identifies the call in the script the page runs, and the source map gives the
 * place.
 */
function originFromSource(
  context: SourceContext,
  node: ReactNode,
  source: NonNullable<ReactNode["source"]>,
): Promise<Origin> {
  const { positions } = context;
  return originIn(context, source.file, async (file) => {
    const places: Located[] = [];
    for (const script of await positions.scriptsNaming(source.file)) {
      const code = (await positions.scripts.text(script)) ?? "";
      const offset = findJsxCall(code, source.line, source.column);
      if (offset === null) continue;
      const before = code.slice(0, offset);
      const line = before.split("\n").length;
      const column = offset - before.lastIndexOf("\n");
      const position = await positions.original(script, line, column);
      if (position?.file !== source.file) continue;
      const call = { direct: true, byComponent: false, names: new Set<string>() };
      const place = await placeOf(context, file, position, node, call);
      if (place !== "mismatch") places.push(place);
    }
    return agreed(places);
  });
}

async function originOf(context: SourceContext, node: ReactNode): Promise<Origin> {
  if (node.stack) return originFromStack(context, node, node.stack);
  if (node.source) return originFromSource(context, node, node.source);
  // Up to React 18, only the code compiled with the project carries a source.
  return ELSEWHERE;
}

export async function reactOrigins(
  context: SourceContext,
  { host, owners, outer }: ReactProbe,
): Promise<ElementOrigins> {
  return {
    framework: "react",
    component: plainName(owners.at(0)?.name),
    outer,
    own: await originOf(context, host),
    owners: owners.map((owner) => ({
      component: plainName(owner.name),
      given: owner.props.list.some(([name]) => name !== "key"),
      origin: () => originOf(context, owner),
    })),
  };
}
