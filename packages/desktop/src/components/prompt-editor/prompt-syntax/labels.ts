import { formatFileLocation } from "../file-reference";
import { parsePromptReferences } from "./references";
import type { PromptReference, PromptReferenceMatch, PromptReferenceOptions } from "./types";

const CADENCR_NAMESPACE = "cadencr:";
const PROJECT_SEPARATOR = " / ";

export interface PromptReferenceLabelOptions {
  /** The prompt's own project: a conversation of another one then shows its project. */
  currentProject?: string;
}

/** Whether a command is one of Cadencr's own skills (`cadencr:review`). */
export function isCadencrCommand(name: string): boolean {
  return name.startsWith(CADENCR_NAMESPACE) && name.length > CADENCR_NAMESPACE.length;
}

/** A conversation's label, as a prompt writes it. */
export function conversationLabel(project: string, title: string): string {
  return `${project}${PROJECT_SEPARATOR}${title}`;
}

/** Splits a conversation label as written, "project / title". */
export function conversationLabelParts(label: string): { project: string | null; title: string } {
  const separator = label.indexOf(PROJECT_SEPARATOR);
  const project = label.slice(0, Math.max(separator, 0)).trim();
  const title = label.slice(separator + PROJECT_SEPARATOR.length).trim();
  return separator === -1 || !project || !title
    ? { project: null, title: label }
    : { project, title };
}

function pathSegments(path: string): string[] {
  return path.split("/").filter((segment) => segment !== "" && segment !== ".");
}

/**
 * The shortest suffix that tells each path from the others with its basename:
 * one entry per distinct path.
 */
function shortPaths(paths: ReadonlySet<string>): Map<string, string> {
  const labels = new Map<string, string>();
  let pending = Array.from(paths, (path) => ({ path, segments: pathSegments(path) }));
  for (let depth = 1; pending.length > 0; depth++) {
    const suffixes = pending.map(({ segments }) => segments.slice(-depth).join("/"));
    const uses = new Map<string, number>();
    for (const suffix of suffixes) uses.set(suffix, (uses.get(suffix) ?? 0) + 1);
    pending = pending.filter(({ path, segments }, index) => {
      const suffix = suffixes[index];
      if (uses.get(suffix) !== 1 && segments.length > depth) return true;
      labels.set(path, suffix || path);
      return false;
    });
  }
  return labels;
}

function ambiguousTitles(references: readonly PromptReference[]): ReadonlySet<string> {
  const featureByTitle = new Map<string, number>();
  const ambiguous = new Set<string>();
  for (const reference of references) {
    if (reference.kind !== "conversation") continue;
    const { title } = conversationLabelParts(reference.label);
    const known = featureByTitle.get(title);
    if (known === undefined) featureByTitle.set(title, reference.featureId);
    else if (known !== reference.featureId) ambiguous.add(title);
  }
  return ambiguous;
}

/** The short name of each reference, told apart from the others of the same prompt. */
export function promptReferenceLabels(
  references: readonly PromptReference[],
  { currentProject }: PromptReferenceLabelOptions = {},
): string[] {
  const files = references.filter((reference) => reference.kind === "file");
  const shortFiles = shortPaths(new Set(files.map((file) => file.path)));
  const titles = ambiguousTitles(references);
  return references.map((reference) => {
    switch (reference.kind) {
      case "file": {
        const name = shortFiles.get(reference.path) ?? reference.path;
        if (reference.isDir) return name.endsWith("/") ? name : `${name}/`;
        return reference.line === undefined ? name : `${name}:${reference.line}`;
      }
      case "conversation": {
        const { project, title } = conversationLabelParts(reference.label);
        const isElsewhere = currentProject !== undefined && project !== currentProject;
        return isElsewhere || titles.has(title) ? reference.label : title;
      }
      case "command":
        return isCadencrCommand(reference.name)
          ? reference.name.slice(CADENCR_NAMESPACE.length)
          : reference.name;
    }
  });
}

export interface LabelledPromptReference extends PromptReferenceMatch {
  label: string;
}

/** Every reference of a prompt, in order, with its short name. */
export function readPromptReferences(
  text: string,
  options: PromptReferenceOptions & PromptReferenceLabelOptions = {},
): LabelledPromptReference[] {
  const matches = parsePromptReferences(text, options);
  const labels = promptReferenceLabels(
    matches.map((match) => match.reference),
    options,
  );
  return matches.map((match, index) => ({ ...match, label: labels[index] }));
}

/** What the short label leaves out: the full path, "project / title" or command. */
export function promptReferenceTitle(reference: PromptReference): string {
  switch (reference.kind) {
    case "file":
      return formatFileLocation(reference);
    case "conversation":
      return reference.label;
    case "command":
      return `${reference.trigger}${reference.name}`;
  }
}
