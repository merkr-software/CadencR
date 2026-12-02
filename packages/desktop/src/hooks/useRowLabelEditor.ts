import { translateUi } from "@/lib/i18n/ui";
import { useCallback, useMemo, useState } from "react";
import { toast } from "sonner";
import { useUpdateFeatureLabel, type Feature } from "@/api/generated";
import type { FeatureLabelEditing } from "@/components/ProjectFeatureRowParts";
import { apiErrorMessage } from "@/lib/api-errors";
import { normalizeLabel } from "@/lib/feature-labels";
import { invalidateFeatureQueries } from "@/lib/featureUpdated";

/**
 * The inline label editor of a conversation row outside its project, as a
 * project row has it.
 */
export function useRowLabelEditor(feature: Feature): {
  editor: FeatureLabelEditing | undefined;
  start: () => void;
} {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const { mutate, isPending } = useUpdateFeatureLabel({
    mutation: {
      onSuccess: (_data, variables) => {
        setEditing(false);
        invalidateFeatureQueries(variables.id, ["label"]);
      },
      onError: (error) =>
        toast.error(
          apiErrorMessage(
            error,
            translateUi(
              "project.featuresController.labelUpdateFailed",
              "Failed to update feature label",
            ),
          ),
        ),
    },
  });
  const currentLabel = feature.label ?? "";
  const start = useCallback((): void => {
    setDraft(currentLabel);
    setEditing(true);
  }, [currentLabel]);
  const editor = useMemo<FeatureLabelEditing | undefined>(() => {
    if (!editing) return undefined;
    return {
      draft,
      isSaving: isPending,
      onDraftChange: setDraft,
      onSave: (override) => {
        const normalized = normalizeLabel(override ?? draft);
        if (normalizeLabel(currentLabel) === normalized) setEditing(false);
        else mutate({ id: feature.id, data: { label: normalized } });
      },
      onCancel: () => setEditing(false),
    };
  }, [currentLabel, draft, editing, feature.id, isPending, mutate]);
  return { editor, start };
}
