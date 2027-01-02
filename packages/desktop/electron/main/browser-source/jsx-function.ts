import { isNode, nodesIn, type AstNode } from "./jsx-names";
import type { JsxTag } from "./jsx-tag";

/** A function of a JSX file, and what it can return. */
export interface JsxFunction {
  /** As a stack trace writes it: `App`, `Row.render`; empty without a name. */
  name: string;
  /** 0-based. */
  line: number;
  lines: number;
  /** The expressions it returns. */
  returned: unknown[];
  /**
   * The tags that can be the child number `index` of what it returns. `null`
   * when it can also be an element written elsewhere: a prop, what a call gives.
   */
  results: (index: number) => JsxTag[] | null;
  /** Whether it returns what this tag creates, and not something around it. */
  returns: (tag: JsxTag) => boolean;
}

/** One possible result: its children, or `null` for anything not written there. */
type Result = (JsxTag[] | null)[] | null;

const NO_ELEMENT = /^(?:Null|Boolean|String|Numeric|BigInt|Template)Literal$|^(?:Binary|Unary)Expr/;

export function functionReader(
  tags: ReadonlyMap<AstNode, JsxTag>,
  fragments: ReadonlySet<string>,
): {
  functions: JsxFunction[];
  open: (node: AstNode, name: string) => JsxFunction | null;
} {
  const functions: JsxFunction[] = [];
  return { functions, open };

  function open(node: AstNode, name: string): JsxFunction | null {
    const isFunction = /Function|^(?:Class|Object)(?:Private)?Method$/.test(node.type);
    const { start, end } = location(node) ?? {};
    if (!isFunction || !start || !end || !isNode(node.body)) return null;
    const isBlock = node.body.type === "BlockStatement";
    const returned: unknown[] = isBlock ? [] : [node.body];
    const results = (index: number): JsxTag[] | null => {
      if (node.generator) return null;
      const found: JsxTag[] = [];
      for (const result of returned.flatMap(resultsOf)) {
        const child = result && (index < result.length ? result[index] : []);
        if (!child) return null;
        found.push(...child);
      }
      return found;
    };
    const returns = (tag: JsxTag): boolean =>
      returned.flatMap(resultsOf).some((result) => result?.some((child) => child?.includes(tag)));
    const line = start.line - 1;
    const read = { name, line, lines: end.line - line, returned, results, returns };
    functions.push(read);
    return read;
  }

  /** React shows the children of a fragment without a key in its place. */
  function resultsOf(value: unknown): Result[] {
    return alternatives(value).map((node) => {
      if (node === null) return null;
      const tag = tags.get(node);
      const isFragment = tag
        ? fragments.has(tag.name) && !tag.attributes.some(({ name }) => name === "key")
        : node.type === "JSXFragment";
      if (!isFragment) return tag ? [[tag]] : [];
      // `{...props}` or `children=` can hold what it shows.
      if (tag && (tag.spread || tag.attributes.length > 0)) return null;
      const children = childrenOf(node);
      const slots = children?.map(slotOf) ?? null;
      // An only child can be a list, which then takes the fragment's place.
      return slots?.length === 1 && slots[0] === null ? null : slots;
    });
  }

  function slotOf(child: unknown): JsxTag[] | null {
    const found: JsxTag[] = [];
    for (const node of alternatives(child)) {
      if (node === null) return null;
      const tag = tags.get(node);
      if (tag) found.push(tag);
    }
    return found;
  }

  /** The tags and fragments an expression can give; `null` for anything else. */
  function alternatives(value: unknown): (AstNode | null)[] {
    if (!isNode(value)) return []; // `return;`
    switch (value.type) {
      case "JSXElement":
        return [tags.has(value) ? value : null];
      case "JSXFragment":
        return [value];
      case "ConditionalExpression":
        return [...alternatives(value.consequent), ...alternatives(value.alternate)];
      case "LogicalExpression":
        // What `&&` gives of its left side is never an element.
        return value.operator === "&&"
          ? alternatives(value.right)
          : [...alternatives(value.left), ...alternatives(value.right)];
      case "JSXExpressionContainer":
      case "ParenthesizedExpression":
      case "TSAsExpression":
      case "TSSatisfiesExpression":
      case "TSNonNullExpression":
        return alternatives(value.expression);
      case "JSXText":
        return [];
      case "Identifier":
        return value.name === "undefined" ? [] : [null];
      default:
        return NO_ELEMENT.test(value.type) ? [] : [null];
    }
  }
}

/** The children the compiler keeps, or `null` when their number is not known. */
function childrenOf(node: AstNode): AstNode[] | null {
  const children = nodesIn(node.children);
  if (children.some((child) => child.type === "JSXSpreadChild" || isWrittenSpace(child)))
    return null;
  return children.filter((child) => {
    if (child.type === "JSXExpressionContainer")
      return isNode(child.expression) && child.expression.type !== "JSXEmptyExpression";
    // Text that only lays the code out is dropped.
    return child.type !== "JSXText" || !/^[ \t\r\n]*[\r\n][ \t\r\n]*$/.test(String(child.value));
  });
}

/** `&#32;` alone: compilers do not agree on keeping it. */
function isWrittenSpace({ type, value, extra }: AstNode): boolean {
  const raw = typeof extra === "object" && extra && "raw" in extra ? String(extra.raw) : "";
  return type === "JSXText" && raw.includes("&") && !/[^ \t\r\n]/.test(String(value));
}

function location(node: AstNode): { start?: { line: number }; end?: { line: number } } | null {
  return typeof node.loc === "object" ? node.loc : null;
}
