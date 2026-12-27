/** Which accounts the user keeps out of sight, one per provider or profile. */
import { z } from "zod";
import { parseJsonSetting } from "@/lib/json-setting";

export const HIDDEN_QUOTAS_SETTING = "quota_hidden_accounts";

export interface QuotaProfile {
  id: string;
  label: string;
}

/** `provider`, or `provider/profile` for a provider that has profiles. */
export function quotaAccountId(provider: string, profile?: string): string {
  return profile == null ? provider : `${provider}/${profile}`;
}

const NONE: readonly string[] = [];

/** The service answers a malformed value with an error, or in the bulk list with the default. */
export function parseHiddenQuotas(raw: string | null | undefined): readonly string[] {
  return parseJsonSetting(raw, z.array(z.string()), "a list of accounts").value ?? NONE;
}

export function withHiddenQuota(
  hidden: readonly string[],
  account: string,
  hide: boolean,
): readonly string[] {
  const others = hidden.filter((id) => id !== account);
  return hide ? [...others, account] : others;
}

export function hidesSomeOf(hidden: readonly string[], provider: string): boolean {
  return hidden.some((id) => id === provider || id.startsWith(`${provider}/`));
}

export function visibleProfiles(
  provider: string,
  profiles: readonly QuotaProfile[],
  hidden: readonly string[],
): QuotaProfile[] {
  return profiles.filter(({ id }) => !hidden.includes(quotaAccountId(provider, id)));
}

/**
 * The profile whose account stands for a provider that has some hidden: the
 * selected one, else the first shown. Undefined when all are hidden.
 */
export function shownProfile(
  provider: string,
  { profiles, selected }: { profiles: readonly QuotaProfile[]; selected: string | null },
  hidden: readonly string[],
): QuotaProfile | undefined {
  const visible = visibleProfiles(provider, profiles, hidden);
  return visible.find(({ id }) => id === selected) ?? visible[0];
}
