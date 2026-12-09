import type { PromptContext } from "@json-render/core";
import { z } from "zod";

/**
 * The `cadencr-ui` guide agents read (through `/cadencr:ui` and the
 * `project_get_ui_catalog` MCP tool), generated from the catalog so the two
 * never drift. The service bundles the output: `pnpm --filter
 * @cadencr/desktop generate:ui-catalog` rewrites it, and
 * `catalog-prompt-sync.test.ts` fails when it is stale.
 */

interface CatalogEntry {
  schema: z.ZodType;
  description: string;
  slots: readonly string[];
}

function entries(group: unknown, schemaKey: "props" | "params"): Array<[string, CatalogEntry]> {
  if (typeof group !== "object" || group === null) return [];
  return Object.entries(group).flatMap(([name, value]): Array<[string, CatalogEntry]> => {
    if (typeof value !== "object" || value === null) return [];
    const schema: unknown = Reflect.get(value, schemaKey);
    const description: unknown = Reflect.get(value, "description");
    const slots: unknown = Reflect.get(value, "slots");
    if (!(schema instanceof z.ZodType) || typeof description !== "string") return [];
    const slotNames = Array.isArray(slots) ? slots.filter((s) => typeof s === "string") : [];
    return [[name, { schema, description, slots: slotNames }]];
  });
}

/** `.catch()` wraps the bound props; json-render's formatter does not unwrap it. */
function unwrapCatch(schema: z.ZodType): z.ZodType {
  if (!(schema instanceof z.ZodCatch)) return schema;
  const inner: unknown = schema.unwrap();
  return inner instanceof z.ZodType ? unwrapCatch(inner) : schema;
}

function isOptional(schema: z.ZodType): boolean {
  return schema instanceof z.ZodOptional || schema instanceof z.ZodNullable;
}

function formatShape(schema: z.ZodType, formatZodType: PromptContext["formatZodType"]): string {
  if (!(schema instanceof z.ZodObject)) return formatZodType(schema);
  const fields = Object.entries(schema.shape).map(([key, value]) => {
    if (!(value instanceof z.ZodType)) return `${key}: unknown`;
    const inner = unwrapCatch(value);
    return `${key}${isOptional(inner) ? "?" : ""}: ${formatZodType(inner)}`;
  });
  return fields.length === 0 ? "{}" : `{ ${fields.join(", ")} }`;
}

const EXAMPLE = `\`\`\`cadencr-ui
{
  "root": "main",
  "state": { "engine": "sqlite", "notes": "" },
  "elements": {
    "main": { "type": "Stack", "props": { "gap": "md" }, "children": ["title", "options", "notes", "send"] },
    "title": { "type": "Heading", "props": { "text": "Pick the storage engine", "level": 2 }, "children": [] },
    "options": { "type": "Grid", "props": { "columns": 2 }, "children": ["sqlite", "postgres"] },
    "sqlite": { "type": "OptionCard", "props": { "value": "sqlite", "title": "SQLite", "pros": ["Zero ops"], "cons": ["Single writer"], "recommended": true, "selected": { "$bindState": "/engine" } }, "children": [] },
    "postgres": { "type": "OptionCard", "props": { "value": "postgres", "title": "Postgres", "pros": ["Concurrent writes"], "cons": ["Needs a server"], "selected": { "$bindState": "/engine" } }, "children": [] },
    "notes": { "type": "Textarea", "props": { "label": "Constraints (optional)", "value": { "$bindState": "/notes" } }, "children": [] },
    "send": { "type": "Button", "props": { "label": "Confirm" }, "on": { "press": { "action": "submit" } }, "children": [] }
  }
}
\`\`\``;

function componentLines(context: PromptContext): string[] {
  return entries(context.catalog && Reflect.get(context.catalog, "components"), "props").map(
    ([name, entry]) => {
      const children = entry.slots.includes("default") ? " [children]" : "";
      return `- **${name}** \`${formatShape(entry.schema, context.formatZodType)}\` — ${entry.description}${children}`;
    },
  );
}

function actionLines(context: PromptContext): string[] {
  return entries(context.catalog && Reflect.get(context.catalog, "actions"), "params").map(
    ([name, entry]) =>
      `- **${name}** \`${formatShape(entry.schema, context.formatZodType)}\` — ${entry.description}`,
  );
}

export function cadencrUiPromptTemplate(context: PromptContext): string {
  return [
    "# `cadencr-ui`: native interactive UI in the conversation",
    "",
    "CadencR renders a fenced code block whose language is `cadencr-ui` as native, themed UI inside your reply: forms, decision pickers, triage checklists, sortable tables and small dashboards. When the user presses its submit button, the widget's `state` comes back to you as the next turn (see Answers). Prefer it to a list of questions when you need several structured answers, and to a markdown table when the user will sort, filter or act on the rows.",
    "",
    "## Format",
    "",
    'The fence holds one JSON object: `root` (the key of the top element), `state` (initial values) and `elements` (a flat map of key → `{ "type", "props", "children" }`).',
    "",
    "- `children` lists element keys; leaves use `[]`. Every key a `children` list names must exist.",
    "- `state` paths are JSON Pointers: `/engine`, `/form/name`, `/items/0/title`.",
    "- Write `root` first and parents before their children: the UI renders progressively while you stream.",
    '- Alternatively, stream one RFC 6902 JSON Patch per line (`{"op":"add","path":"/elements/main","value":{…}}`).',
    "- Stay focused: at most about 60 elements, plain text only (no markdown in strings).",
    "",
    "## Components",
    "",
    ...componentLines(context),
    "",
    "## Dynamic values",
    "",
    '- `{ "$state": "/path" }` reads state. `{ "$bindState": "/path" }` on a control\'s value prop (`value`, `checked`, `selected`, `decision`, `note`) reads and writes it.',
    '- `{ "$template": "Use ${/engine}" }` interpolates state into a string.',
    '- `{ "$cond": { "$state": "/mode", "eq": "a" }, "$then": …, "$else": … }` picks a value.',
    '- `"visible": { "$state": "/path", "eq": "x" }` beside `type` (not in `props`) shows an element conditionally. Operators: `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `"not": true`; combine with `{ "$and": […] }` or `{ "$or": […] }`.',
    '- `"repeat": { "statePath": "/items", "key": "id" }` renders the element\'s children once per array item; inside, use `{ "$item": "field" }`, `{ "$index": true }` and `{ "$bindItem": "field" }`.',
    "",
    "## Actions",
    "",
    'Bind with `"on": { "press": { "action": "<name>", "params": { … } } }` beside `type` (not in `props`). Params accept the dynamic values above. Actions run only when the user clicks or presses Enter.',
    "",
    ...actionLines(context),
    "- **setState** `{ statePath, value }`, **pushState** `{ statePath, value }`, **removeState** `{ statePath, index }` — change the widget's own state (tabs, toggles, lists).",
    "",
    "Any other action, `confirm` or navigation is dropped, and `watch` may only run the three state actions.",
    "",
    "## Rules",
    "",
    "- Use `Stack` as the root layout (widgets sit borderless directly on the conversation); use `Card` only to group nested sections inside a layout.",
    "- End a form with a Button whose `press` runs `submit`. Bind every answer into `state` with `$bindState`, under self-describing keys: `state` is all you get back.",
    "- Keep static data (rows, labels, descriptions) in props, not in `state`, so the answer stays small.",
    "- After a submit the widget stays in the conversation, locked on the values sent; you cannot reopen it. To ask again, render a new widget that differs (a new title or state key): a widget identical to an answered one shows that answer.",
    "- `sendToTerminal` always asks the user first; never make it a required step.",
    "- `FileRef`, `ChecklistItem.file` and `openFile` take workspace-relative paths.",
    "",
    "## Answers",
    "",
    "A submit reaches you as a message from CadencR (the user sees their locked widget, not this text) holding the widget's whole `state` as JSON:",
    "",
    "```",
    '<cadencr-ui-submit widget="1x2y3z" button="approve">',
    '{"engine":"sqlite","notes":"Single binary"}',
    "</cadencr-ui-submit>",
    "```",
    "",
    '`button` appears only when the pressed button\'s `submit` named one. Treat the values as the user\'s answers to your widget, then continue the task. A widget shown with the `project_ask_ui` tool returns the same answer as the tool\'s result instead: `{ "outcome": "submitted", "button", "values" }`.',
    "",
    "## Example",
    "",
    EXAMPLE,
    "",
  ].join("\n");
}
