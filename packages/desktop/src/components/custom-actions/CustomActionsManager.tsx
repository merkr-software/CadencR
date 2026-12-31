import { translateUi, useUiTranslation } from "@/lib/i18n/ui";
import { useState, type ReactElement } from "react";
import { toast } from "@/lib/toast";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2Icon, PlusIcon } from "lucide-react";

import {
  getListCustomActionsQueryKey,
  useListCustomActions,
  useReorderCustomActions,
  type CustomAction,
} from "@/api/generated";
import { Button } from "@/components/ui/button";
import { ErrorRow, LoadingRow } from "@/components/settings/SettingsStateRows";
import { apiErrorMessage } from "@/lib/api-errors";
import { useCustomActionsUiStore } from "@/stores/custom-actions-ui-store";
import { CustomActionManagerRow } from "./CustomActionManagerRow";
import { DeleteCustomActionDialog } from "./DeleteCustomActionDialog";

type ManagerScope = { scope: "global" } | { scope: "project"; projectId: number };

/** Move `id` to `toIndex`, keeping everything else in order. */
export function moveId(ids: readonly number[], id: number, toIndex: number): number[] {
  const rest = ids.filter((candidate) => candidate !== id);
  const clamped = Math.max(0, Math.min(rest.length, toIndex));
  return [...rest.slice(0, clamped), id, ...rest.slice(clamped)];
}

/**
 * One list of actions — the global ones, or one project's — to add, edit,
 * reorder (drag, or the row menu) and delete. The header shows the project's
 * actions first, then the global ones, each in this order. Rows for a
 * `SettingsCard`, which the caller owns.
 */
export function CustomActionsManager(props: ManagerScope): ReactElement {
  const { t } = useUiTranslation();
  const projectId = props.scope === "project" ? props.projectId : null;
  const query = useListCustomActions(projectId == null ? {} : { project_id: projectId });
  const actions = (query.data ?? []).filter((action) => action.scope === props.scope);
  const reorder = useReorderInList(projectId);
  const [deleting, setDeleting] = useState<CustomAction | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  const ids = actions.map((action) => action.id);
  const move = (id: number, toIndex: number): void => {
    const next = moveId(ids, id, toIndex);
    if (next.some((candidate, index) => candidate !== ids[index])) reorder.mutate(next);
  };
  const openEditor = (action?: CustomAction): void =>
    useCustomActionsUiStore.getState().openEditor({ action, projectId, defaultScope: props.scope });

  if (query.isPending)
    return (
      <div className="p-4">
        <LoadingRow
          label={t("customActions.customActionsManager.loadingActions", "Loading actions…")}
        />
      </div>
    );
  if (query.isError) {
    return (
      <div className="p-4">
        <ErrorRow
          label={t("customActions.manager.loadFailed", "Could not load actions: {{error}}", {
            error: apiErrorMessage(query.error, t("common.unknownError", "Unknown error")),
          })}
        />
      </div>
    );
  }
  return (
    <div className="divide-y divide-border">
      {actions.length > 0 && (
        <ol
          aria-label={t(
            "customActions.customActionsManager.actionsInHeaderOrder",
            "Actions, in header order",
          )}
          className="divide-y divide-border"
        >
          {actions.map((action, index) => (
            <CustomActionManagerRow
              key={action.id}
              action={action}
              index={index}
              count={actions.length}
              dragging={dragged === action.id}
              onDragStart={() => setDragged(action.id)}
              onDragEnd={() => setDragged(null)}
              onDropOn={() => {
                if (dragged != null) move(dragged, index);
                setDragged(null);
              }}
              onMove={(toIndex) => move(action.id, toIndex)}
              onEdit={() => openEditor(action)}
              onDelete={() => setDeleting(action)}
            />
          ))}
        </ol>
      )}
      <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-3">
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {actions.length === 0 ? (
            <EmptyActionsNote scope={props.scope} />
          ) : reorder.isPending ? (
            <>
              <Loader2Icon className="size-3 animate-spin" aria-hidden />
              {t("customActions.customActionsManager.savingOrder", "Saving order…")}
            </>
          ) : null}
        </p>
        <Button size="sm" variant="outline" className="phone:min-h-11" onClick={() => openEditor()}>
          <PlusIcon />
          {t("customActions.new", "New action")}
        </Button>
      </div>
      <DeleteCustomActionDialog action={deleting} onClose={() => setDeleting(null)} />
    </div>
  );
}

function EmptyActionsNote({ scope }: { scope: ManagerScope["scope"] }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <>
      {scope === "global"
        ? t("customActions.manager.globalEmpty", "No action is shared by every project yet.")
        : t("customActions.manager.projectEmpty", "This project has no actions of its own yet.")}
    </>
  );
}

function useReorderInList(projectId: number | null | undefined) {
  const queryClient = useQueryClient();
  const mutation = useReorderCustomActions({
    mutation: {
      onSuccess: () => queryClient.invalidateQueries({ queryKey: getListCustomActionsQueryKey() }),
      onError: (error) =>
        toast.error(
          translateUi(
            "customActions.manager.reorderFailed",
            "Could not reorder actions: {{error}}",
            { error: apiErrorMessage(error, translateUi("common.unknownError", "Unknown error")) },
          ),
          { scope: { projectId } },
        ),
    },
  });
  return {
    isPending: mutation.isPending,
    mutate: (ids: number[]) => mutation.mutate({ data: { ids } }),
  };
}
