import { z } from "zod";

/** Shapes returned by `SOURCE_PROBE_SCRIPT`. The page can forge all of it. */

const propsSchema = z.object({
  /** False when the list was cut: a missing name then proves nothing. */
  complete: z.boolean(),
  /** Name and value; `null` for anything but a short string. */
  list: z.array(z.tuple([z.string().max(200), z.string().max(200).nullable()])).max(60),
});

const reactNodeSchema = z.object({
  name: z.string().max(100),
  /** React 18 and earlier. */
  source: z
    .object({
      file: z.string().max(4096),
      line: z.number().int().min(0),
      column: z.number().int().min(0),
    })
    .nullable(),
  /** React 19: the stack of the JSX call. */
  stack: z.string().max(8000).nullable(),
  /**
   * The render `stack` is from: the `last` one, or the `first` when React does
   * not tell; `returned` when it also is what a component may have made.
   */
  render: z.enum(["last", "first", "returned"]),
  /** Its place among the children of what is around it. */
  index: z.number().int().min(0),
  props: propsSchema,
});

const reactProbeSchema = z.object({
  framework: z.literal("react"),
  host: reactNodeSchema,
  /** The component that created the element, then the one that created it, … */
  owners: z.array(reactNodeSchema).max(12),
  /** The element is what its component returns, or holds the children given to it. */
  outer: z.boolean(),
});

/** The children Vue rendered in an element, and which one leads to the node. */
interface VuePlace {
  /** `e:<tag>`, `c`omponent, `f`ragment, `t`ext, co`m`ment, `s`tatic block, `?`. */
  slots: string[];
  slot: number;
}

export interface VueNode {
  /** Empty for a component. */
  tag: string;
  props: ProbeProps;
  content: "none" | "text" | "nodes" | "other";
  /** Its text, when it is short and there is nothing else in it. */
  text: string | null;
  /** Attributes the component received from its user and passed on here. */
  inherited: string[];
  /** Part of a block of static HTML: `props` are its DOM attributes. */
  fixed: boolean;
  /** The element around it, when the same template wrote it. */
  parent: (VueNode & VuePlace) | null;
  /** Its place at the top of the template, when several elements are there. */
  root?: VuePlace | null;
  /** The component around it in the same template; absent when not looked for. */
  within?: VueComponentUse | null;
}

export interface VueComponentUse {
  /** What the component can be called in that template. */
  names: string[];
  node: VueNode;
}

const vuePlaceShape = {
  slots: z.array(z.string().max(110)).max(200),
  slot: z.number().int().min(-1),
};
const vueNodeShape = {
  tag: z.string().max(100),
  props: propsSchema,
  content: z.enum(["none", "text", "nodes", "other"]),
  text: z.string().max(500).nullable(),
  inherited: z.array(z.string().max(200)).max(60),
  fixed: z.boolean(),
  root: z.object(vuePlaceShape).nullish(),
};
const vueParentSchema: z.ZodType<VueNode["parent"]> = z.lazy(() =>
  z.object({ ...vueNodeShape, ...vuePlaceShape, parent: vueParentSchema }).nullable(),
);
const vueUseSchema: z.ZodType<VueComponentUse> = z.lazy(() =>
  z.object({ names: z.array(z.string().max(100)).max(20), node: vueNodeSchema }),
);
const vueNodeSchema: z.ZodType<VueNode> = z.object({
  ...vueNodeShape,
  parent: vueParentSchema,
  within: vueUseSchema.nullish(),
});

const vueProbeSchema = z.object({
  framework: z.literal("vue"),
  name: z.string().max(100),
  file: z.string().max(4096).nullable(),
  node: vueNodeSchema,
  /** Where its component is used, then the component that uses it, … */
  owners: z
    .array(
      z.object({
        file: z.string().max(4096).nullable(),
        names: z.array(z.string().max(100)).max(20),
        node: vueNodeSchema,
        /** The component received props or slots there. */
        given: z.boolean(),
      }),
    )
    .max(12),
  outer: z.boolean(),
});

const probeSchema = z.discriminatedUnion("framework", [reactProbeSchema, vueProbeSchema]);

export type ProbeProps = z.infer<typeof propsSchema>;
export type ReactNode = z.infer<typeof reactNodeSchema>;
export type ReactProbe = z.infer<typeof reactProbeSchema>;
export type VueProbe = z.infer<typeof vueProbeSchema>;
export type SourceProbe = z.infer<typeof probeSchema>;

/** `null` for a page without React or Vue, and for anything malformed. */
export function parseSourceProbe(value: unknown): SourceProbe | null {
  const parsed = probeSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const hoverSchema = z.object({
  rect: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
  probe: z.unknown(),
});
/** An element the pointer rests on during a selection. */
export type SourceHover = z.infer<typeof hoverSchema>;

export function parseSourceHover(value: unknown): SourceHover | null {
  return hoverSchema.safeParse(value).data ?? null;
}
