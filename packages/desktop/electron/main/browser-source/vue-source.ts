import type { VueProbe } from "./probe-schema";
import {
  currentLine,
  isReadable,
  ELSEWHERE,
  oncePerText,
  originIn,
  plainName,
  type ElementOrigins,
  type Origin,
  type SourceContext,
} from "./source-context";
import { VueTemplate, type TemplatePosition } from "./vue-template";

const templateOf = oncePerText((text) => new VueTemplate(text));

/**
 * Vue tells which file rendered an element, never the line. The template is
 * read to find the only tag that can have rendered it; when several can, the
 * file comes without a line.
 */
async function originInTemplate(
  context: SourceContext,
  file: string | null,
  find: (template: VueTemplate) => TemplatePosition | null,
): Promise<Origin> {
  // Libraries are published without their file names.
  if (!file) return ELSEWHERE;
  return originIn(context, file, async (current) => {
    const loaded = await context.positions.loadedContent(file);
    if (!loaded) return null;
    const { content } = loaded;
    if (!isReadable(current, content)) return null;
    const position = find(templateOf(context, content));
    const line = position && currentLine(current, { ...loaded, ...position });
    return position && line !== null ? { line, column: position.column } : null;
  });
}

export async function vueOrigins(
  context: SourceContext,
  { name, file, node, owners, outer }: VueProbe,
): Promise<ElementOrigins> {
  return {
    framework: "vue",
    component: plainName(name),
    outer,
    own: await originInTemplate(context, file, (template) => template.findElement(node)),
    owners: owners.map((owner) => ({
      component: plainName(owner.names.at(0)),
      given: owner.given,
      origin: () =>
        originInTemplate(context, owner.file, (template) => template.findComponent(owner)),
    })),
  };
}
