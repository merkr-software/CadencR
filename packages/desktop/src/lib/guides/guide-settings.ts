import { useCallback, useMemo } from "react";
import { z } from "zod";
import type { SettingUpdate } from "@/hooks/setting-persistence";
import { useSetting } from "@/hooks/useSetting";
import { parseJsonSetting } from "@/lib/json-setting";
import { useGuideStore } from "@/stores/guide-store";
import type { GuideId } from "./guide-types";

/** Mirrored in `packages/base/src/settings_allowlist/keys.rs`. */
const GUIDES_ENABLED_KEY = "guides_enabled";
const GUIDES_SEEN_KEY = "guides_seen";
export const GUIDES_BASELINE_KEY = "guides_baseline_version";

const seenSchema = z.array(z.string());

function parseSeen(raw: string | null | undefined): string[] {
  return parseJsonSetting(raw, seenSchema, "").value ?? [];
}

export interface GuidePreferences {
  /** Guides open by themselves. On until the user turns them off. */
  enabled: boolean;
  /** Resolves false after a failed write, already reported. */
  setEnabled: (next: boolean) => Promise<boolean>;
  isSaving: boolean;
  /** Ids of the guides the user closed or finished; may name retired ones. */
  seen: ReadonlySet<string>;
  markSeen: (id: GuideId) => void;
  /** See `canOpenByItself`. */
  baseline: string | null;
  /** Every value above comes from the backend. */
  isReady: boolean;
  /** One of them could not be read: `isReady` stays false. */
  hasFailed: boolean;
}

/** What the backend remembers of the guides, shared by every device of the user. */
export function useGuidePreferences(): GuidePreferences {
  const enabled = useSetting(GUIDES_ENABLED_KEY);
  const seen = useSetting(GUIDES_SEEN_KEY);
  const baseline = useSetting(GUIDES_BASELINE_KEY);

  const { setValue: writeEnabled } = enabled;
  const setEnabled = useCallback(
    (next: boolean): Promise<boolean> => writeEnabled(next ? "true" : "false"),
    [writeEnabled],
  );
  const { setValue: writeSeen } = seen;
  const markSeen = useCallback(
    (id: GuideId): void => {
      useGuideStore.getState().markOver(id);
      const add: SettingUpdate = (confirmed) => {
        // Unread: writing this one alone would erase the others.
        if (confirmed === undefined) return null;
        const ids = parseSeen(confirmed);
        return ids.includes(id) ? null : JSON.stringify([...ids, id]);
      };
      void writeSeen(add, { compareAndSwap: true });
    },
    [writeSeen],
  );
  const seenIds = useMemo(() => new Set(parseSeen(seen.value)), [seen.value]);
  // A failed read must not bring back a guide the user already closed.
  const settings = [enabled, seen, baseline];
  const hasFailed = settings.some((setting) => setting.isFetched && Boolean(setting.error));
  const isReady = settings.every((setting) => setting.isFetched && !setting.error);

  return useMemo(
    () => ({
      enabled: enabled.value !== "false",
      setEnabled,
      isSaving: enabled.isSaving,
      seen: seenIds,
      markSeen,
      baseline: baseline.value,
      isReady,
      hasFailed,
    }),
    [
      enabled.value,
      enabled.isSaving,
      setEnabled,
      seenIds,
      markSeen,
      baseline.value,
      isReady,
      hasFailed,
    ],
  );
}
