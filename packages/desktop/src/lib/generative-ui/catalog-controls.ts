import { z } from "zod";
import {
  LONG_TEXT,
  optional,
  SHORT_TEXT,
  text,
  tone,
} from "@/lib/generative-ui/catalog-components";

/**
 * Props of the interactive `cadencr-ui` components. A bound prop
 * (`{ "$bindState": "/path" }`) resolves to whatever the state holds, so its
 * schema falls back to empty (`.catch(null)`) rather than rejecting the whole
 * control when the agent seeded the state with the wrong type.
 */
const bound = <T extends z.ZodType>(schema: T) => schema.nullish().catch(null);

const option = z.union([
  text(80),
  z.object({ value: text(80), label: text(120), description: optional(text(SHORT_TEXT)) }),
]);
const options = z.array(option).min(1).max(50);

export const CHECKLIST_DECISIONS = ["fix", "skip", "explain"] as const;
const decision = z.enum(CHECKLIST_DECISIONS);
export const SEVERITIES = ["info", "low", "medium", "high", "critical"] as const;

const fieldLabel = {
  label: optional(text(SHORT_TEXT)),
  description: optional(text(SHORT_TEXT)),
};

export const controlComponents = {
  Button: {
    props: z.object({
      label: text(80),
      variant: optional(z.enum(["primary", "secondary", "outline", "ghost", "danger"])),
      size: optional(z.enum(["sm", "md"])),
      disabled: optional(z.boolean()),
    }),
    description: 'Clickable button (default size md). Event: "press".',
  },
  Input: {
    props: z.object({
      ...fieldLabel,
      value: bound(z.union([text(LONG_TEXT), z.number()])),
      placeholder: optional(text(SHORT_TEXT)),
      type: optional(z.enum(["text", "number", "email", "url"])),
    }),
    description: 'Single-line text field; bind `value`. Event: "submit" (Enter).',
  },
  Textarea: {
    props: z.object({
      ...fieldLabel,
      value: bound(text(LONG_TEXT * 4)),
      placeholder: optional(text(SHORT_TEXT)),
      rows: optional(z.number().int().min(2).max(12)),
    }),
    description: "Multi-line text field; bind `value`.",
  },
  Select: {
    props: z.object({
      ...fieldLabel,
      value: bound(text(80)),
      options,
      placeholder: optional(text(SHORT_TEXT)),
    }),
    description: "Dropdown; bind `value`. Options are strings or { value, label, description? }.",
  },
  Checkbox: {
    props: z.object({
      label: text(SHORT_TEXT),
      description: optional(text(SHORT_TEXT)),
      checked: bound(z.boolean()),
    }),
    description: "Checkbox with label; bind `checked`.",
  },
  Switch: {
    props: z.object({
      label: text(SHORT_TEXT),
      description: optional(text(SHORT_TEXT)),
      checked: bound(z.boolean()),
    }),
    description: "On/off toggle with label; bind `checked`.",
  },
  RadioGroup: {
    props: z.object({ ...fieldLabel, value: bound(text(80)), options }),
    description: "Single choice among a few visible options; bind `value`.",
  },
  Slider: {
    props: z.object({
      ...fieldLabel,
      value: bound(z.number()),
      min: optional(z.number()),
      max: optional(z.number()),
      step: optional(z.number().positive()),
      unit: optional(text(20)),
    }),
    description: "Numeric slider (default 0-100); bind `value`.",
  },
  ToggleGroup: {
    props: z.object({
      ...fieldLabel,
      value: bound(z.union([text(80), z.array(text(80)).max(50)])),
      options,
      multiple: optional(z.boolean()),
    }),
    description:
      "Segmented buttons; bind `value` (a string, or an array of strings when `multiple`).",
  },
};

export const ideComponents = {
  FileRef: {
    props: z.object({
      path: text(1_024),
      line: optional(z.number().int().min(1)),
      column: optional(z.number().int().min(1)),
      label: optional(text(SHORT_TEXT)),
    }),
    description:
      "Clickable `path[:line]` that opens the file in CadencR's editor. Paths are workspace-relative.",
  },
  ChecklistItem: {
    props: z.object({
      title: text(SHORT_TEXT),
      detail: optional(text(LONG_TEXT)),
      file: optional(text(1_024)),
      line: optional(z.number().int().min(1)),
      severity: optional(z.enum(SEVERITIES)),
      choices: optional(z.array(decision).min(1).max(3)),
      decision: bound(decision),
      note: bound(text(LONG_TEXT)),
    }),
    description:
      "Review or triage finding with Fix / Skip / Explain choices and an optional note. Bind `decision` and `note` to state.",
  },
  OptionCard: {
    props: z.object({
      value: text(80),
      title: text(SHORT_TEXT),
      description: optional(text(LONG_TEXT)),
      pros: optional(z.array(text(SHORT_TEXT)).max(8)),
      cons: optional(z.array(text(SHORT_TEXT)).max(8)),
      badges: optional(z.array(z.object({ label: text(80), tone: optional(tone) })).max(6)),
      recommended: optional(z.boolean()),
      selected: bound(text(80)),
    }),
    description:
      "Selectable option for a decision, with pros, cons and tradeoff badges. Bind every card of a group's `selected` to the same state path; clicking a card writes its `value` there.",
  },
};
