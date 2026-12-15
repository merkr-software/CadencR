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
