import { getIconForFile } from "@react-symbols/icons/utils";
import type { translateUi } from "@/lib/i18n/ui";
import { getFileName } from "@/lib/file-language";
import { isCadencrCommand, promptReferenceTitle, type PromptReference } from "../prompt-syntax";
import { svgIconImage } from "./svg-image";
import "./prompt-reference.css";

/** The project glyph of a conversation reference. */
export interface PromptReferenceProject {
  /** Hex color without `#`, as project settings store it. */
  color: string;
  /** A decodable image URL, or `null` to draw the color dot. */
  iconUrl: string | null;
}

type Glyph = "file" | "folder" | "conversation" | "command" | "cadencr";

/**
 * What a reference's element carries on every surface. `prompt-reference.css`
 * draws the rest, glyph included, so the element's only text is the label.
 */
export interface PromptReferenceLook {
  className: string;
  title: string;
  /** `data-*` attributes. */
  data: Readonly<Record<`data-${string}`, string>>;
  /** CSS custom properties. */
  style: Readonly<Record<`--${string}`, string>>;
}

const CLASS_NAME = "prompt-reference";

function glyphOf(reference: PromptReference): Glyph {
  switch (reference.kind) {
    case "file":
      return reference.isDir ? "folder" : "file";
    case "conversation":
      return "conversation";
    case "command":
      return isCadencrCommand(reference.name) ? "cadencr" : "command";
  }
}

const imageByIcon = new Map<unknown, string>();

/** The file-type icon `FileSymbolIcon` shows, as a CSS image. */
function fileIconImage(path: string): string {
  const icon = getIconForFile({ fileName: getFileName(path), width: 16, height: 16 });
  let image = imageByIcon.get(icon.type);
  if (image === undefined) {
    image = svgIconImage(icon);
    imageByIcon.set(icon.type, image);
  }
  return image;
}

function projectStyle(project: PromptReferenceProject | null): PromptReferenceLook["style"] {
  if (!project) return {};
  return {
    "--prompt-reference-color": `#${project.color}`,
    ...(project.iconUrl ? { "--prompt-reference-image": `url("${project.iconUrl}")` } : {}),
  };
}

export function promptReferenceLook(
  reference: PromptReference,
  project: PromptReferenceProject | null = null,
): PromptReferenceLook {
  const glyph = glyphOf(reference);
  const hasLogo = reference.kind === "conversation" && Boolean(project?.iconUrl);
  return {
    className: CLASS_NAME,
    title: promptReferenceTitle(reference),
    data: {
      "data-prompt-reference": glyph,
      ...(hasLogo ? { "data-project-logo": "" } : {}),
      ...(reference.kind === "command" ? { "data-trigger": reference.trigger } : {}),
    },
    style:
      reference.kind === "conversation"
        ? projectStyle(project)
        : glyph === "file" && reference.kind === "file"
          ? { "--prompt-reference-image": fileIconImage(reference.path) }
          : {},
  };
}

/** "File src/a.ts": what a screen reader says where the eye sees a glyph and a short name. */
export function promptReferenceAccessibleName(
  reference: PromptReference,
  t: typeof translateUi,
): string {
  const title = promptReferenceTitle(reference);
  switch (glyphOf(reference)) {
    case "file":
      return t("conversation.composer.reference.file", "File {{path}}", { path: title });
    case "folder":
      return t("conversation.composer.reference.folder", "Folder {{path}}", { path: title });
    case "conversation":
      return t("conversation.composer.reference.conversation", "Conversation {{title}}", { title });
    case "command":
    case "cadencr":
      return t("conversation.composer.reference.command", "Command {{command}}", {
        command: title,
      });
  }
}

/**
 * Dresses an element React does not render (a Lexical node's DOM) as a
 * reference. Its text is the caller's: the label.
 */
export function dressPromptReference(
  element: HTMLElement,
  reference: PromptReference,
  t: typeof translateUi,
): void {
  const look = promptReferenceLook(reference);
  element.classList.add(look.className);
  element.title = look.title;
  element.spellcheck = false;
  // A bare span cannot carry an accessible name.
  element.setAttribute("role", "img");
  element.setAttribute("aria-label", promptReferenceAccessibleName(reference, t));
  for (const [name, value] of Object.entries(look.data)) element.setAttribute(name, value);
  for (const [name, value] of Object.entries(look.style)) element.style.setProperty(name, value);
}

/** Shows `project` as the glyph of a dressed conversation reference; `null` clears it. */
export function setPromptReferenceProject(
  element: HTMLElement,
  project: PromptReferenceProject | null,
): void {
  const style = projectStyle(project);
  for (const name of ["--prompt-reference-color", "--prompt-reference-image"] as const) {
    if (style[name] === undefined) element.style.removeProperty(name);
    else element.style.setProperty(name, style[name]);
  }
  element.toggleAttribute("data-project-logo", Boolean(project?.iconUrl));
}
