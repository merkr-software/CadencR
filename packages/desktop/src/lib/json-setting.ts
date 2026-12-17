import type { z } from "zod";
import { LANGUAGE_SETTING } from "@/lib/i18n/languages";

/** Workspace setting prefix; each configurable skill stores under `virtual_skill_config.<name>`. */
export const VIRTUAL_SKILL_CONFIG_SETTING_PREFIX = "virtual_skill_config.";

/**
 * Workspace setting keys that must be read from their own single-key endpoint
 * rather than satisfied or overwritten from the bulk `/api/workspace/settings`
 * snapshot:
 * - `ui_language`: its single-key endpoint resolves the one-time upgrade invitation.
 * - `virtual_skill_config.*`: the bulk endpoint strips malformed entries with a
 *   settings-file warning, whereas the single-key endpoint returns a strict
 *   error so the wizard can surface corrupt preferences instead of silently
 *   treating them as unset.
 */
export function requiresSingleWorkspaceSettingRead(key: string): boolean {
  return key === LANGUAGE_SETTING || key.startsWith(VIRTUAL_SKILL_CONFIG_SETTING_PREFIX);
}

export type ParsedJsonSetting<T> = { value: T | null; error: string | null };

/**
 * A workspace setting stored as JSON, checked against `schema`. An unset
 * setting reads as null with no error; a malformed one says why, with
 * `expected` naming the shape when the JSON parses but doesn't fit.
 */
export function parseJsonSetting<T>(
  raw: string | null | undefined,
  schema: z.ZodType<T>,
  expected: string,
): ParsedJsonSetting<T> {
  if (!raw) return { value: null, error: null };
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    return { value: null, error: error instanceof Error ? error.message : String(error) };
  }
  const result = schema.safeParse(json);
  return result.success ? { value: result.data, error: null } : { value: null, error: expected };
}
