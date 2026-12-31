import { translateUi } from "@/lib/i18n/ui";
/**
 * Feature-scoped prompt draft persistence.
 *
 * Draft ownership is intentionally simple: one draft belongs to one feature.
 * The draft is stored in `feature_settings` under `draft_prompt`, so it can be
 * restored before any agent session row exists and cannot leak through
 * session-id transitions such as `/clear`.
 */
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import {
  getGetFeatureSettingsQueryKey,
  useGetFeatureSettings,
  useSetFeatureSetting,
  type FeatureSetting,
} from "@/api/generated";
import { settingsArrayToMap } from "@/api/settings";
import { apiErrorMessage } from "@/lib/api-errors";
import { isFeatureDeleted } from "@/lib/saved-feature";

/** The conversation setting its unsent prompt is kept in. */
export const FEATURE_DRAFT_KEY = "draft_prompt";
/** Read only: "true" while the service holds files attached to that prompt. */
const DRAFT_ATTACHMENTS_KEY = "draft_attachments";

interface UsePromptDraftOptions {
  featureId: number | undefined;
}

export interface UsePromptDraftResult {
  initialDraft: string | null;
  draftFeatureId: number | null;
  /** Whether files attached to the draft are saved too (`draft-attachment-saves`). */
  hasAttachments: boolean;
  saveDraft: (text: string | null) => void;
}

export function resetPromptDraftMemoryForTest(): void {}

function draftFromSettings(
  settings: Array<{ key: string; value: string }> | undefined,
): string | null {
  const value = settingsArrayToMap(settings)[FEATURE_DRAFT_KEY];
  return value ? value : null;
}

function upsertDraftSetting(
  settings: FeatureSetting[] | undefined,
  value: string,
): FeatureSetting[] | undefined {
  // A saved draft alone cannot stand in for the feature's full settings.
  if (!settings) return undefined;
  const index = settings.findIndex((setting) => setting.key === FEATURE_DRAFT_KEY);
  if (index < 0) return [...settings, { key: FEATURE_DRAFT_KEY, value }];
  if (settings[index]?.value === value) return settings;
  return settings.map((setting, i) => (i === index ? { ...setting, value } : setting));
}

function reportDraftSaveError(featureId: number, error: unknown): void {
  toast.error(
    translateUi(
      "conversation.composer.usePromptDraft.saveFailed",
      "Could not save draft: {{error}}",
      {
        error: apiErrorMessage(
          error,
          translateUi("conversation.composer.usePromptDraft.unknownError", "Unknown error"),
        ),
      },
    ),
    { scope: { featureId } },
  );
}

export function usePromptDraft({ featureId }: UsePromptDraftOptions): UsePromptDraftResult {
  const queryClient = useQueryClient();
  const featureSettingsQuery = useGetFeatureSettings(featureId ?? 0, {
    query: { enabled: !!featureId },
  });
  // `mutateAsync`: its outcome arrives even once the view unmounted (the
  // flush on unmount), where `mutate`'s callbacks would be dropped.
  const { mutateAsync: saveFeatureSetting } = useSetFeatureSetting();

  const restoredFromSettings = useMemo(
    () => draftFromSettings(featureSettingsQuery.data),
    [featureSettingsQuery.data],
  );
  const hasAttachments =
    settingsArrayToMap(featureSettingsQuery.data)[DRAFT_ATTACHMENTS_KEY] === "true";
  const pendingRef = useRef<{ value: string | null; seq: number } | undefined>(undefined);
  const requestSeqRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flushSave = useCallback(
    (targetFeatureId: number | undefined): void => {
      if (pendingRef.current === undefined) return;
      const draft = pendingRef.current.value;
      const requestSeq = pendingRef.current.seq;
      pendingRef.current = undefined;
      // A deleted conversation (one moved to another machine too) took its draft with it.
      if (!targetFeatureId || isFeatureDeleted(targetFeatureId)) return;
      const value = draft ?? "";
      saveFeatureSetting({ id: targetFeatureId, data: { key: FEATURE_DRAFT_KEY, value } }).then(
        (): void => {
          if (requestSeqRef.current !== requestSeq) return;
          queryClient.setQueryData(
            getGetFeatureSettingsQueryKey(targetFeatureId),
            (settings: FeatureSetting[] | undefined) => upsertDraftSetting(settings, value),
          );
        },
        (error: unknown): void => {
          // Deleted meanwhile: its draft went with it, there is nothing to report.
          if (requestSeqRef.current !== requestSeq || isFeatureDeleted(targetFeatureId)) return;
          reportDraftSaveError(targetFeatureId, error);
        },
      );
    },
    [queryClient, saveFeatureSetting],
  );

  useEffect(() => {
    if (!featureSettingsQuery.isError || featureSettingsQuery.data !== undefined) return;
    toast.error(
      translateUi(
        "conversation.composer.usePromptDraft.loadFailed",
        "Could not load draft: {{error}}",
        {
          error: apiErrorMessage(
            featureSettingsQuery.error,
            translateUi("conversation.composer.usePromptDraft.unknownError", "Unknown error"),
          ),
        },
      ),
      { scope: { featureId } },
    );
  }, [
    featureSettingsQuery.data,
    featureSettingsQuery.error,
    featureSettingsQuery.isError,
    featureId,
  ]);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      flushSave(featureId);
    };
  }, [featureId, flushSave]);

  const saveDraft = useCallback(
    (text: string | null): void => {
      const requestSeq = requestSeqRef.current + 1;
      requestSeqRef.current = requestSeq;
      pendingRef.current = { value: text, seq: requestSeq };
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        flushSave(featureId);
      }, 500);
    },
    [featureId, flushSave],
  );

  return useMemo(
    () => ({
      initialDraft: restoredFromSettings,
      draftFeatureId: featureSettingsQuery.data ? (featureId ?? null) : null,
      hasAttachments,
      saveDraft,
    }),
    [featureId, featureSettingsQuery.data, hasAttachments, restoredFromSettings, saveDraft],
  );
}
