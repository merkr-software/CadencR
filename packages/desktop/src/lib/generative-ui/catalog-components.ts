import { z } from "zod";

/**
 * Props of the `cadencr-ui` layout and display components. Every optional
 * prop also accepts `null` (models write both), every string and list is
 * bounded so a runaway spec cannot exhaust the renderer, and unknown keys are
 * stripped by Zod's default object mode.
 */
export const optional = <T extends z.ZodType>(schema: T) => schema.nullish();
export const text = (max: number) => z.string().max(max);

export const TONES = ["neutral", "info", "success", "warning", "danger"] as const;
export const tone = z.enum(TONES);
export const GAPS = ["none", "xs", "sm", "md", "lg"] as const;
const gap = z.enum(GAPS);

export const SHORT_TEXT = 200;
export const LONG_TEXT = 4_000;

const tableCell = z.union([z.string().max(LONG_TEXT), z.number(), z.boolean()]).nullable();

export const layoutComponents = {
  Stack: {
    props: z.object({
      direction: optional(z.enum(["vertical", "horizontal"])),
      gap: optional(gap),
      align: optional(z.enum(["start", "center", "end", "stretch"])),
      justify: optional(z.enum(["start", "center", "end", "between"])),
      wrap: optional(z.boolean()),
    }),
    slots: ["default"],
    description: "Flex container stacking its children vertically (default) or horizontally.",
  },
  Grid: {
    props: z.object({
      columns: optional(z.number().int().min(1).max(4)),
      gap: optional(gap),
    }),
    slots: ["default"],
    description:
      "Responsive grid of equal columns (1-4, default 2); collapses to one column when narrow.",
  },
  Card: {
    props: z.object({
      title: optional(text(SHORT_TEXT)),
      description: optional(text(LONG_TEXT)),
    }),
    slots: ["default"],
    description: "Bordered panel grouping related content, with an optional title.",
  },
  Collapsible: {
    props: z.object({
      title: text(SHORT_TEXT),
      defaultOpen: optional(z.boolean()),
    }),
    slots: ["default"],
    description: "Section the user expands or folds; children show when open.",
  },
  Tabs: {
    props: z.object({
      tabs: z
        .array(z.object({ value: text(80), label: text(80) }))
        .min(1)
        .max(8),
      defaultValue: optional(text(80)),
    }),
    slots: ["default"],
    description: "Tab strip. Give exactly one child per tab, in the same order as `tabs`.",
  },
  Separator: {
    props: z.object({}),
    description: "Thin horizontal rule between groups.",
  },
};

export const displayComponents = {
  Heading: {
    props: z.object({
      text: text(SHORT_TEXT),
      level: optional(z.number().int().min(1).max(4)),
    }),
    description: "Section title (level 1-4, default 2).",
  },
  Text: {
    props: z.object({
      text: text(LONG_TEXT),
      tone: optional(tone),
      size: optional(z.enum(["xs", "sm", "md"])),
      weight: optional(z.enum(["normal", "medium", "semibold"])),
      mono: optional(z.boolean()),
    }),
    description: "Paragraph of plain text (no markdown).",
  },
  Badge: {
    props: z.object({ label: text(80), tone: optional(tone) }),
    description: "Small status pill.",
  },
  Callout: {
    props: z.object({
      title: optional(text(SHORT_TEXT)),
      text: text(LONG_TEXT),
      tone: optional(tone),
    }),
    description: "Highlighted note, warning or error message.",
  },
  Metric: {
    props: z.object({
      label: text(80),
      value: z.union([text(80), z.number()]),
      delta: optional(text(40)),
      trend: optional(z.enum(["up", "down", "flat"])),
      hint: optional(text(SHORT_TEXT)),
    }),
    description: "Key number with label and optional delta (trend colors the delta).",
  },
  Table: {
    props: z.object({
      columns: z
        .array(
          z.object({
            key: text(80),
            label: text(80),
            align: optional(z.enum(["left", "center", "right"])),
          }),
        )
        .min(1)
        .max(12),
      rows: z.array(z.record(z.string().max(80), tableCell)).max(200),
      sortable: optional(z.boolean()),
      filterable: optional(z.boolean()),
      emptyText: optional(text(SHORT_TEXT)),
    }),
    description:
      "Data table; rows map column keys to values. `sortable` sorts on header click, `filterable` adds a search box. Max 200 rows.",
  },
  Progress: {
    props: z.object({
      value: z.number().min(0).max(100),
      label: optional(text(SHORT_TEXT)),
      tone: optional(tone),
    }),
    description: "Progress bar from 0 to 100.",
  },
  CodeSnippet: {
    props: z.object({
      code: text(20_000),
      language: optional(text(40)),
      title: optional(text(SHORT_TEXT)),
    }),
    description: "Read-only highlighted code.",
  },
};
