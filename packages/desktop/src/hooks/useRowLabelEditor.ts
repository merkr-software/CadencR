import { translateUi } from "@/lib/i18n/ui";
import { useCallback, useMemo, useRef, useState } from "react";
import { toast } from "@/lib/toast";
import { useUpdateFeatureLabel, type Feature } from "@/api/generated";
import type { FeatureLabelEditing } from "@/components/ProjectFeatureRowParts";
import { apiErrorMessage } from "@/lib/api-errors";
import { normalizeLabel } from "@/lib/feature-labels";
import { invalidateFeatureQueries } from "@/lib/featureUpdated";

/** One editor per project list, or per standalone row in a cross-project list. */
export function useRowLabelEditor() {
  const [editingFeatureId, setEditingFeatureId] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const cancel = useCallback(() => setEditingFeatureId(null), []);
  const start = useCallback((feature: Feature) => {
    setEditingFeatureId(feature.id);
    setDraft(feature.label ?? "");
  }, []);
  const { mutate, isPending } = useUpdateFeatureLabel({
    mutation: {
      onSuccess: (_data, variables) => {
        cancel();
        setDraft("");
        invalidateFeatureQueries(variables.id, ["label"]);
      },
      onError: (error, variables) =>
        toast.error(
          apiErrorMessage(
            error,
            translateUi(
              "project.featuresController.labelUpdateFailed",
              "Failed to update feature label",
            ),
          ),
          { scope: { featureId: variables.id } },
        ),
    },
  });
  return useMemo(
    () => ({
      start,
      editingFeatureId,
      editorFor(feature: Feature): FeatureLabelEditing | undefined {
        if (feature.id !== editingFeatureId) return undefined;
        return {
          draft,
          isSaving: isPending,
          onDraftChange: setDraft,
          onSave: (override) => {
            const label = normalizeLabel(override ?? draft);
            if (normalizeLabel(feature.label ?? "") === label) cancel();
            else mutate({ id: feature.id, data: { label } });
          },
          onCancel: cancel,
        };
      },
    }),
    [cancel, draft, editingFeatureId, isPending, mutate, start],
  );
}

/**
 * "Set label" from a row's context menu: `start` runs once the menu has fully
 * closed. Opening the editor straight from `onSelect` races Radix's focus and
 * pointer teardown.
 */
export function useLabelEditAfterMenu(start: () => void): {
  request: () => void;
  onCloseAutoFocus: (event: Event) => void;
} {
  const requestedRef = useRef(false);
  return {
    request: () => {
      requestedRef.current = true;
    },
    onCloseAutoFocus: (event) => {
      if (!requestedRef.current) return;
      requestedRef.current = false;
      event.preventDefault();
      start();
    },
  };
}
