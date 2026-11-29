import { translateUi, type UiTranslator } from "@/lib/i18n/ui";
import { z } from "zod";
import type {
  ManagedCatalogResponse,
  ManagedProviderInventoryEntry,
  ManagedProviderPackage,
} from "@/api/generated";
import { providerPackageSchema } from "./marketplace-provider-package";
import { catalogMembers, signedMixedCatalogSchema } from "./marketplace-catalog";
import { providerHandoffsSchema } from "./marketplace-provider-handoff";

const nullableText = z.string().nullable().optional();
const signedProviderCatalogSchema = z.union([
  z
    .object({
      signature: z
        .object({ algorithm: z.literal("ed25519"), key_id: z.string(), value: z.string() })
        .strict(),
      signed: z
        .object({
          schema_version: z.literal(1),
          generated_at: z.string(),
          expires_at: z.string(),
          packages: z.array(providerPackageSchema),
        })
        .strict(),
    })
    .strict(),
  signedMixedCatalogSchema,
]);
export const catalogSchema = z
  .object({
    source_configured: z.boolean(),
    cache_status: z.enum(["missing", "verified", "invalid", "expired"]),
    refreshed: z.boolean(),
    used_cached_verified_catalog: z.boolean(),
    signer_key_id: nullableText,
    generated_at: nullableText,
    expires_at: nullableText,
    error: nullableText,
    error_code: nullableText,
    recommended_versions: z.record(z.string(), z.string()).optional(),
    /** Versions that cannot install on the service host, id → version → why. */
    unavailable_versions: z
      .record(z.string(), z.record(z.string(), z.enum(["platform", "protocol"])))
      .optional(),
    index: signedProviderCatalogSchema.nullable().optional(),
  })
  .strict();
export const entrySchema = z.object({
  id: z.string(),
  version: nullableText,
  digest: nullableText,
  active_now: z.boolean(),
  active_after_restart: z.boolean(),
  enabled_after_restart: z.boolean(),
  restart_required: z.boolean(),
  error: nullableText,
  error_code: nullableText,
  history: z.array(
    z.object({
      action: z.enum(["installed", "updated", "rolled_back", "enabled", "disabled", "removed"]),
      sequence: z.number(),
      occurred_at: z.string(),
      version: nullableText,
      digest: nullableText,
      previous_version: nullableText,
      previous_digest: nullableText,
    }),
  ),
  quarantine: z.array(
    z.object({
      code: z.string(),
      message: z.string(),
      occurred_at: z.string(),
      stage: z.string(),
      version: z.string(),
      provider_id: z.string(),
      sequence: z.number(),
      digest: nullableText,
    }),
  ),
});
const processControlSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("applied") }),
  z.object({ status: z.literal("unavailable"), reason: z.string() }),
]);
export const inventorySchema = z
  .object({
    providers: z.array(entrySchema),
    process_policy: z.object({
      memory_limit: processControlSchema,
      child_count_limit: processControlSchema,
      cpu_limit: processControlSchema,
      descendant_termination: processControlSchema,
      default_one_shot_timeout_seconds: z.number(),
    }),
    trust: z.object({
      status: z.enum(["configured", "unconfigured", "invalid"]),
      error: nullableText,
      error_code: nullableText,
      key_id: nullableText,
    }),
    blocklist: z.object({
      cache_status: z.enum(["missing", "verified", "invalid"]),
      error: nullableText,
      error_code: nullableText,
      source_configured: z.boolean(),
    }),
  })
  .passthrough();

/** A confirmed result, or a change Cadencr did not confirm (shown as a failure). */
export interface MarketplaceNotice {
  tone: "done" | "error";
  text: (t: UiTranslator) => string;
}

type ConfirmedAction = "install" | "update" | "remove" | "apply" | "duplicate";

const CONFIRMED_ACTIONS: Record<ConfirmedAction, (t: UiTranslator, id: string) => string> = {
  install: (t, id) =>
    t("marketplace.activity.confirmedInstall", "{{id}}: install confirmed by Cadencr.", { id }),
  update: (t, id) =>
    t("marketplace.activity.confirmedUpdate", "{{id}}: update confirmed by Cadencr.", { id }),
  remove: (t, id) =>
    t("marketplace.activity.confirmedRemove", "{{id}}: remove confirmed by Cadencr.", { id }),
  apply: (t, id) =>
    t("marketplace.activity.confirmedApply", "{{id}}: apply confirmed by Cadencr.", { id }),
  duplicate: (t, id) =>
    t("marketplace.activity.confirmedDuplicate", "{{id}}: duplicate confirmed by Cadencr.", { id }),
};

export function confirmedAction(t: UiTranslator, action: { kind: ConfirmedAction; id: string }) {
  return CONFIRMED_ACTIONS[action.kind](t, action.id);
}

/** Host-created failures keep their translation data while rendered in the Marketplace. */
export class MarketplaceOperationError extends Error {
  constructor(readonly text: (t: UiTranslator) => string) {
    super(text(translateUi));
  }
}

/** The service's code for a build with no catalog feed compiled in (dev builds, forks). */
export const CATALOG_SOURCE_NOT_CONFIGURED = "MANAGED_CATALOG_SOURCE_NOT_CONFIGURED";

export function catalogSourceMissing(catalog?: ManagedCatalogResponse): boolean {
  return catalog?.error_code === CATALOG_SOURCE_NOT_CONFIGURED;
}

export function usableCatalog(catalog?: ManagedCatalogResponse): boolean {
  return (
    catalog?.cache_status === "verified" &&
    !!catalog.index &&
    Date.parse(catalog.index.signed.expires_at) > Date.now()
  );
}
export function groupPackages(packages: ManagedProviderPackage[]): ManagedProviderPackage[][] {
  const groups = new Map<string, ManagedProviderPackage[]>();
  for (const entry of packages) {
    const group = groups.get(entry.agent.id);
    if (group) group.push(entry);
    else groups.set(entry.agent.id, [entry]);
  }
  return [...groups.values()].sort((a, b) => a[0].agent.name.localeCompare(b[0].agent.name));
}
export function installedRevision(entry?: ManagedProviderInventoryEntry): boolean {
  return !!entry?.version && !!entry.digest;
}

const transportErrorSchema = z.object({
  code: z.enum(["ECONNABORTED", "ETIMEDOUT", "ERR_NETWORK"]),
});

/** The request never got an answer from the service: the connection was lost or timed out. */
export function isTransportError(error: unknown): boolean {
  return transportErrorSchema.safeParse(error).success;
}

/** Display only the service's stable error shape; never arbitrary provider output. */
export function marketplaceError(error: unknown, t: UiTranslator = translateUi): string | null {
  if (!error) return null;
  if (error instanceof MarketplaceOperationError) return error.text(t);
  if (isTransportError(error))
    return t(
      "marketplace.activity.unknownOutcome",
      "Connection lost or timed out. The operation outcome is unknown; recheck Installed before retrying.",
    );
  const response = z
    .object({ response: z.object({ data: z.object({ error: z.string(), code: z.string() }) }) })
    .safeParse(error);
  if (response.success)
    return `${response.data.response.data.code}: ${response.data.response.data.error}`;
  return error instanceof Error
    ? error.message
    : t("marketplace.activity.requestFailed", "Marketplace request failed.");
}

/** Only presentation is filtered; callers keep the complete signed envelope for mutations. */
export function providerCatalogPackages(
  index?: NonNullable<ManagedCatalogResponse["index"]> | null,
): ManagedProviderPackage[] {
  if (!index) return [];
  if (index.signed.schema_version === 1) {
    const signed = signedProviderCatalogSchema.parse(index).signed;
    if (signed.schema_version === 1) return signed.packages;
  }
  // Schema 2, standalone providers and plugin members alike: each installs by
  // its own id. Entries are parsed (once per catalog) by `catalogMembers`.
  const handoffs = providerHandoffsSchema.parse(
    "provider_handoffs" in index.signed ? index.signed.provider_handoffs : [],
  );
  return catalogMembers(index.signed.packages).flatMap((entry) => {
    if (entry.kind !== "provider") return [];
    const { id, version } = entry.package.agent;
    return handoffs.some(
      (record) => record.provider_id === id && Object.hasOwn(record.retired_versions, version),
    )
      ? []
      : [entry.package];
  });
}
