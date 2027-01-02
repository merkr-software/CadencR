import type { JsxTag } from "./jsx-tag";

export type AstNode = { type: string } & Record<string, unknown>;

export const isNode = (value: unknown): value is AstNode =>
  typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";

export const nodesIn = (value: unknown): AstNode[] =>
  Array.isArray(value) ? value.filter(isNode) : [];

/** The name of an identifier, or nothing. */
export const nameIn = (node: unknown): string =>
  isNode(node) && typeof node.name === "string" ? node.name : "";

export const PLAIN_TAG = /^[a-z][\w-]*$/;

/** What the tags of a file can stand for, from what the file binds to their names. */
export class ComponentNames {
  /** The names React's `Fragment` has in the file. */
  readonly fragments = new Set(["Fragment", "React.Fragment"]);
  private readonly modules = new Map<string, "component" | "wrapped">();
  /** Bound again inside a function: the name can be anything there. */
  private readonly rebound = new Set<string>();

  kindOf(tag: string): JsxTag["kind"] {
    if (PLAIN_TAG.test(tag)) return "plain";
    const [name] = tag.split(".");
    return (!this.rebound.has(name) && this.modules.get(name)) || "variable";
  }

  /** Reads a statement at the top of the module. */
  addStatement(statement: unknown): void {
    if (!isNode(statement)) return;
    const node = isNode(statement.declaration) ? statement.declaration : statement;
    if (/^(?:Function|Class)Declaration$/.test(node.type)) {
      this.modules.set(nameIn(node.id), "component");
    }
    for (const part of node.type === "ImportDeclaration" ? nodesIn(node.specifiers) : []) {
      const local = nameIn(part.local);
      this.modules.set(local, "wrapped"); // its own file can name it otherwise
      if (!isNode(node.source) || node.source.value !== "react") continue;
      this.fragments.add(nameIn(part.imported) === "Fragment" ? local : `${local}.Fragment`);
    }
    for (const { id, init } of node.kind === "const" ? nodesIn(node.declarations) : []) {
      if (!isNode(init)) continue;
      if (/Function|^Class/.test(init.type)) this.modules.set(nameIn(id), "component");
      if (/^Call|^TaggedTemplate/.test(init.type)) this.modules.set(nameIn(id), "wrapped");
    }
  }

  /** Reads the names a node binds: parameters, and what a function declares. */
  addBindings(node: AstNode, inFunction: boolean): void {
    for (const parameter of nodesIn(node.params)) this.addPattern(parameter);
    const declares = /^(?:VariableDeclarator|FunctionDeclaration|ClassDeclaration)$/;
    if (inFunction && declares.test(node.type)) this.addPattern(node.id);
  }

  private addPattern(value: unknown): void {
    if (Array.isArray(value)) value.forEach((item) => this.addPattern(item));
    if (!isNode(value)) return;
    if (value.type === "Identifier") this.rebound.add(nameIn(value));
    // A default value (`= 1`) or a type binds nothing.
    for (const part of [value.properties, value.elements, value.argument, value.left])
      this.addPattern(part);
    if (value.type === "ObjectProperty") this.addPattern(value.value);
  }
}
