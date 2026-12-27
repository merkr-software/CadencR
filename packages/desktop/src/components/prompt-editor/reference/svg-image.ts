import { isValidElement, type ReactElement, type ReactNode } from "react";

/** SVG attributes whose name is camelCase in markup too; React's others are kebab-case. */
const CAMEL_CASE_ATTRIBUTES = new Set([
  "baseFrequency",
  "clipPathUnits",
  "gradientTransform",
  "gradientUnits",
  "maskContentUnits",
  "maskUnits",
  "numOctaves",
  "patternContentUnits",
  "patternTransform",
  "patternUnits",
  "preserveAspectRatio",
  "primitiveUnits",
  "spreadMethod",
  "stdDeviation",
  "viewBox",
]);
const NAMESPACED_ATTRIBUTES: Readonly<Record<string, string>> = {
  xlinkHref: "xlink:href",
  xmlSpace: "xml:space",
  xmlnsXlink: "xmlns:xlink",
};

function kebabCase(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

function escapeMarkup(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
}

function attributeName(name: string): string {
  if (CAMEL_CASE_ATTRIBUTES.has(name)) return name;
  return NAMESPACED_ATTRIBUTES[name] ?? kebabCase(name);
}

function attributeValue(name: string, value: unknown): string | null {
  if (name === "style" && typeof value === "object" && value !== null) {
    return Object.entries(value)
      .map(([property, setting]) => `${kebabCase(property)}:${String(setting)}`)
      .join(";");
  }
  return typeof value === "string" || typeof value === "number" ? String(value) : null;
}

function nodeMarkup(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(nodeMarkup).join("");
  if (typeof node === "string" || typeof node === "number") return escapeMarkup(String(node));
  return isValidElement<Record<string, unknown>>(node) ? elementMarkup(node) : "";
}

type IconFunction = (props: Record<string, unknown>) => ReactNode;

function elementMarkup({ type, props }: ReactElement<Record<string, unknown>>): string {
  if (typeof type === "function") return nodeMarkup((type as IconFunction)(props));
  if (typeof type !== "string") return nodeMarkup(props.children as ReactNode);
  const attributes = Object.entries(props).map(([name, value]) => {
    const written = name === "children" ? null : attributeValue(name, value);
    return written === null ? "" : ` ${attributeName(name)}="${escapeMarkup(written)}"`;
  });
  return `<${type}${attributes.join("")}>${nodeMarkup(props.children as ReactNode)}</${type}>`;
}

/**
 * A static SVG icon as a CSS `url(...)`, for glyphs drawn where React cannot
 * render (a Lexical text node). Only for icons that are plain functions of their
 * props, without hooks or a ref: it calls them, so the renderer needs no
 * `react-dom/server`.
 */
export function svgIconImage(icon: ReactElement): string {
  return `url("data:image/svg+xml,${encodeURIComponent(nodeMarkup(icon))}")`;
}
