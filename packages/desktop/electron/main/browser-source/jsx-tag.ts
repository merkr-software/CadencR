import { parse, type parseExpression } from "@babel/parser";

import { functionReader, type JsxFunction } from "./jsx-function";
import { ComponentNames, isNode, nameIn, PLAIN_TAG, type AstNode } from "./jsx-names";
import type { ProbeProps } from "./probe-schema";

/** The opening tag of an element in a JSX file. */
export interface JsxTag {
  name: string;
  /** 0-based. */
  line: number;
  /** 0-based. */
  column: number;
  /** How many lines the opening tag is written on. */
  lines: number;
  attributes: { name: string; /** Its text, or `null` when computed. */ value: string | null }[];
  /** Index of the first attribute after the last `{...spread}`. */
  afterSpread: number;
  /** It has a `{...spread}`. */
  spread: boolean;
  /**
   * What its name stands for: a `plain` tag, a `component` known by that name,
   * one that React can know by another name (`wrapped`: `memo(View)`, an
   * import), or a `variable`, which can be any tag.
   */
  kind: "plain" | "component" | "wrapped" | "variable";
  /** The innermost function it is written in. */
  within: JsxFunction | null;
  /** The names of the functions, classes and variables it is written in. */
  scopes: readonly string[];
}

export interface JsxFile {
  tags: JsxTag[];
  functions: JsxFunction[];
}

type JsxElement = Extract<ReturnType<typeof parseExpression>, { type: "JSXElement" }>;
interface Place {
  within: JsxFunction | null;
  scopes: readonly string[];
  /** What a function written right there is called. */
  name: string;
}

/** Parsing is done at once in the main process: larger files give no line. */
const MAX_CODE_LENGTH = 600_000;

const isElement = (node: AstNode): node is AstNode & JsxElement => node.type === "JSXElement";

/** The tags and functions of a file of the project, or `null` when it cannot be read. */
export function readJsxFile(source: string): JsxFile | null {
  const code = source.replace(/^\uFEFF/, "");
  if (code.length > MAX_CODE_LENGTH) return null;
  const tags = new Map<AstNode, JsxTag>();
  const names = new ComponentNames();
  const reader = functionReader(tags, names.fragments);
  try {
    const { program } = parse(code, {
      sourceType: "module",
      errorRecovery: true,
      plugins: ["jsx", "typescript", "decorators-legacy"],
    });
    for (const statement of program.body) names.addStatement(statement);
    visit(program, { within: null, scopes: [], name: "" });
    for (const tag of tags.values()) tag.kind = names.kindOf(tag.name);
  } catch {
    return null; // another syntax (Flow, MDX…): the file is known, not the line
  }
  return { tags: [...tags.values()], functions: reader.functions };

  function visit(value: unknown, place: Place): void {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, place);
      return;
    }
    if (!isNode(value)) return;
    if (isElement(value)) {
      const tag = readTag(code, value, place);
      if (tag) tags.set(value, tag);
    } else if (value.type === "ReturnStatement") {
      place.within?.returned.push(value.argument);
    }
    const own = nameIn(value.id) || (value.type === "ObjectProperty" ? nameIn(value.key) : "");
    const method = value.type === "ClassMethod" ? `${place.name}.${nameIn(value.key)}` : "";
    names.addBindings(value, place.within !== null);
    const within = reader.open(value, method || own || place.name) ?? place.within;
    const scopes = own ? [...place.scopes, own] : place.scopes;
    // `const App = () => …` names the function, `const App = memo(() => …)` does not.
    const named = /^(?:VariableDeclarator|ObjectProperty|Class\w*|TS\w+)$/.test(value.type);
    const inner = { within, scopes, name: named ? own || place.name : "" };
    for (const [key, child] of Object.entries(value)) {
      if (key !== "loc" && !key.endsWith("Comments")) visit(child, inner);
    }
  }
}

function readTag(
  code: string,
  { openingElement: tag }: JsxElement,
  { within, scopes }: Place,
): JsxTag | null {
  const textOf = (node: { start?: number | null; end?: number | null }): string =>
    code.slice(node.start ?? 0, node.end ?? 0);
  if (!tag.loc) return null;
  const attributes: JsxTag["attributes"] = [];
  let afterSpread = 0;
  for (const attribute of tag.attributes) {
    if (attribute.type === "JSXSpreadAttribute") {
      afterSpread = attributes.length;
      continue;
    }
    const { name, value } = attribute;
    const text = value?.type === "StringLiteral" ? textOf(value).slice(1, -1) : null;
    attributes.push({ name: textOf(name), value: text });
  }
  const { start, end } = tag.loc;
  const name = textOf(tag.name);
  return {
    name,
    line: start.line - 1,
    column: start.column,
    lines: end.line - start.line + 1,
    attributes,
    afterSpread,
    spread: tag.attributes.some(({ type }) => type === "JSXSpreadAttribute"),
    kind: "variable",
    within,
    scopes,
  };
}

/** Whether `tag` can have created an element of this name with these props. */
export function tagFits(tag: JsxTag, name: string, props: ProbeProps): boolean {
  if (PLAIN_TAG.test(tag.name) && tag.name !== name) return false;
  const given = new Map(props.list);
  return tag.attributes.every((attribute, index) => {
    const { name: key, value } = attribute;
    if (key === "key" || key === "ref" || key.startsWith("__")) return true;
    if (!given.has(key)) return !props.complete;
    // Entities and line breaks are rewritten by the compiler, and a later
    // spread can replace the value.
    if (value === null || index < tag.afterSpread || /[&\n]/.test(value)) return true;
    const actual = given.get(key);
    if (actual == null) return value.length > 200;
    // A compiler can add classes of its own (styled-jsx).
    const classes = key === "className" ? actual.split(/\s+/) : null;
    return classes ? value.split(/\s+/).every((c) => !c || classes.includes(c)) : actual === value;
  });
}

/**
 * The tags whose name allows an element of this one. Attributes do not count: a
 * compiler can rewrite them. A component can have another name than its tag
 * (`<Switch.Root>`), which matters when no tag has the same.
 */
export function possibleTags(tags: JsxTag[], name: string): JsxTag[] {
  const isPlain = PLAIN_TAG.test(name);
  const isNamed = isPlain || tags.some((tag) => tag.name === name);
  return tags.filter(
    (tag) =>
      tag.name === name ||
      tag.kind === "variable" ||
      (!isPlain && (tag.kind === "wrapped" || (tag.kind === "component" && !isNamed))),
  );
}
