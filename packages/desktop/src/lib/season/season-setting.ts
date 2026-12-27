import { useCallback, useMemo } from "react";
import type { SettingUpdate } from "@/hooks/setting-persistence";
import { useSetting, useSettingWriter, type SettingWriter } from "@/hooks/useSetting";
import {
  clampSeasonIntensity,
  parseSeasonIntensity,
  type SeasonIntensity,
} from "./season-intensity";

/**
 * Workspace setting that persists the holiday "season mode" overlay
 * (falling snow, snowdrifts on conversation boxes, garlands). Stored as the
 * literal strings `"true"` / `"false"`; a missing value means off.
 *
 * The mode is theme-independent: it layers a canvas overlay + garlands on top
 * of whatever theme is active. Mirrors `season_mode` in
 * `packages/service/src/domain/settings_allowlist/keys.rs`.
 */
export const SEASON_MODE_SETTING_KEY = "season_mode";

/**
 * Workspace setting that remembers the snowfall step chosen on the reglette,
 * written as `"1"` through `"5"`. A missing value means the step 3 snowfall.
 * Mirrors `season_intensity` in
 * `packages/service/src/domain/settings_allowlist/keys.rs`.
 */
export const SEASON_INTENSITY_SETTING_KEY = "season_intensity";

export function parseSeasonMode(value: string | null): boolean {
  return value === "true";
}

/** Flips whatever the backend has confirmed, so two quick clicks never undo each other. */
const flipSeasonMode: SettingUpdate = (confirmed) =>
  parseSeasonMode(confirmed ?? null) ? "false" : "true";

function useFlip(setValue: SettingWriter["setValue"]): () => void {
  return useCallback((): void => {
    void setValue(flipSeasonMode);
  }, [setValue]);
}

/**
 * The toggle alone, for callers that never show the mode (the command
 * palette): it writes without subscribing to the setting's value.
 */
export function useSeasonModeToggle(): () => void {
  return useFlip(useSettingWriter(SEASON_MODE_SETTING_KEY).setValue);
}

export interface UseSeasonModeResult {
  /** The mode as the backend confirmed it. */
  enabled: boolean;
  setEnabled: (next: boolean) => void;
  toggle: () => void;
  isLoading: boolean;
  /** A read of the setting has settled, so `enabled` reflects the backend. */
  isFetched: boolean;
  /** The choice is on its way to the backend. */
  isSaving: boolean;
}

/**
 * Resolved hook for the season-mode overlay. Reads/writes the `season_mode`
 * workspace setting through `useSetting`, so the toggle follows the confirmed
 * value (no optimistic update) and write failures are reported for it.
 */
export function useSeasonMode(): UseSeasonModeResult {
  const { value, setValue, isLoading, isFetched, isSaving } = useSetting(SEASON_MODE_SETTING_KEY);
  const enabled = parseSeasonMode(value);
  const setEnabled = useCallback(
    (next: boolean): void => {
      void setValue(next ? "true" : "false");
    },
    [setValue],
  );
  const toggle = useFlip(setValue);
  return useMemo(
    () => ({ enabled, setEnabled, toggle, isLoading, isFetched, isSaving }),
    [enabled, setEnabled, toggle, isLoading, isFetched, isSaving],
  );
}

export interface UseSeasonIntensityResult {
  /** The step the backend confirmed. */
  intensity: SeasonIntensity;
  setIntensity: (next: SeasonIntensity) => void;
  isLoading: boolean;
  isSaving: boolean;
}

/**
 * Resolved hook for the snowfall reglette. Same confirmed-value plumbing as the
 * mode itself: the snow only changes once the backend took the write, so the
 * overlay never runs an intensity the workspace will not remember.
 */
export function useSeasonIntensity(): UseSeasonIntensityResult {
  const { value, setValue, isLoading, isSaving } = useSetting(SEASON_INTENSITY_SETTING_KEY);
  const intensity = parseSeasonIntensity(value);
  const setIntensity = useCallback(
    (next: SeasonIntensity): void => {
      void setValue(String(clampSeasonIntensity(next)));
    },
    [setValue],
  );
  return useMemo(
    () => ({ intensity, setIntensity, isLoading, isSaving }),
    [intensity, setIntensity, isLoading, isSaving],
  );
}
