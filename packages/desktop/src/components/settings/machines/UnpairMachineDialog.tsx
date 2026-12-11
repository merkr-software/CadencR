import { useQueryClient } from "@tanstack/react-query";
import { useUnpairMachine, type MeshNode } from "@/api/generated";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { replaceMeshNodes } from "./mesh-nodes-cache";

/**
 * Confirm unpairing a machine. Unpairing applies on every machine of the
 * mesh (`DELETE /api/mesh/nodes/{id}`), so the dialog says so; the list is
 * replaced by the one the service answers, never edited ahead of it.
 */
export function UnpairMachineDialog({
  node,
  onOpenChange,
}: {
  node: MeshNode;
  onOpenChange: (open: boolean) => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const queryClient = useQueryClient();
  const unpair = useUnpairMachine({
    mutation: {
      onSuccess: (nodes: MeshNode[]) => replaceMeshNodes(queryClient, nodes),
    },
  });
  return (
    <ConfirmDialog
      open
      onOpenChange={onOpenChange}
      variant="destructive"
      busy={unpair.isPending}
      title={t("settings.machines.unpair.title", "Unpair {{name}}?", { name: node.name })}
      description={t(
        "settings.machines.unpair.description",
        "Every one of your machines forgets it, not only this one: they stop syncing with it, and the phones and browsers it added are signed out of all of them. To use it again, pair it with a new code.",
      )}
      confirmText={t("settings.machines.unpair.confirm", "Unpair everywhere")}
      onConfirm={async () => {
        try {
          await unpair.mutateAsync({ id: node.id });
          return true;
        } catch {
          // Shown in the dialog (`unpair.error`), which stays open to retry.
          return false;
        }
      }}
    >
      {unpair.isError ? (
        <p role="alert" className="text-xs text-destructive">
          {t("settings.machines.unpair.error", "Could not unpair it: {{error}}", {
            error: apiErrorMessage(
              unpair.error,
              t("settings.machines.unknownError", "unknown error"),
            ),
          })}
        </p>
      ) : null}
    </ConfirmDialog>
  );
}
