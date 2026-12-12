import { z } from "zod";
import type {
  RuntimeProviderAccessModeOption,
  RuntimeProviderModeOption,
} from "@/api/agentRuntime";
import type {
  RuntimeSessionConfigOption,
  RuntimeSessionConfigSelectOption,
  RuntimeSessionConfigSnapshot,
} from "@/api/generated";

/**
 * Session config options the host already renders as its own controls, per the
 * `_meta.cadencr` conventions in docs/PROVIDER_SPEC/PROVIDER_PACKAGE.md: a mode
 * selector whose values map to host permission modes drives the mode chip, and
 * an option with `role: "access_mode"` drives the access chip. Showing them in
 * the generic config popover too would offer two controls for one setting.
 */
const cadencrMetaSchema = z.object({
  cadencr: z
    .object({
      role: z.string().optional(),
      permissionMode: z.string().optional(),
      accessMode: z.string().optional(),
    })
    .passthrough(),
});

function cadencrMeta(meta: unknown) {
  const parsed = cadencrMetaSchema.safeParse(meta);
  return parsed.success ? parsed.data.cadencr : undefined;
}

/** A select option's values in display order, with their group name. */
export function flattenChoices(
  option: Extract<RuntimeSessionConfigOption, { type: "select" }>,
): Array<{ option: RuntimeSessionConfigSelectOption; group?: string }> {
  if (option.choices.layout === "ungrouped") {
    return option.choices.options.map((choice) => ({ option: choice }));
  }
  return option.choices.groups.flatMap((group) =>
    group.options.map((choice) => ({ option: choice, group: group.name })),
  );
}

export function isHostRenderedConfigOption(option: RuntimeSessionConfigOption): boolean {
  if (cadencrMeta(option._meta)?.role === "access_mode") return true;
  return (
    option.category === "mode" &&
    option.type === "select" &&
    flattenChoices(option).some(({ option: value }) => !!cadencrMeta(value._meta)?.permissionMode)
  );
}

/** Only offer choices declared at launch and confirmed by the live selector.
 * Legacy connectors can expose native choices without host metadata. */
function liveChoices<T extends { id: string }>(
  selector: RuntimeSessionConfigOption | undefined,
  catalog: readonly T[],
  key: "permissionMode" | "accessMode",
): readonly T[] {
  if (selector?.type !== "select" || !catalog.length) return catalog;
  const live = new Set(
    flattenChoices(selector).map(({ option }) => cadencrMeta(option._meta)?.[key]),
  );
  live.delete(undefined);
  if (!live.size || catalog.every(({ id }) => live.has(id))) return catalog;
  return catalog.filter(({ id }) => live.has(id));
}

export function restrictPermissionModesToSession(
  catalog: readonly RuntimeProviderModeOption[],
  sessionConfig: RuntimeSessionConfigSnapshot | null,
): readonly RuntimeProviderModeOption[] {
  const mode = sessionConfig?.options.find((option) => option.category === "mode");
  return liveChoices(mode, catalog, "permissionMode");
}

export function sessionAccessModes(
  catalog: readonly RuntimeProviderAccessModeOption[],
  sessionConfig: RuntimeSessionConfigSnapshot | null,
): readonly RuntimeProviderAccessModeOption[] {
  const access = sessionConfig?.options.find(
    (option) => cadencrMeta(option._meta)?.role === "access_mode",
  );
  return liveChoices(access, catalog, "accessMode");
}
