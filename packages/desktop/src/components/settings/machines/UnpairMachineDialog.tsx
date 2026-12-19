import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useUnpairMachine, type MeshNode } from "@/api/generated";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { apiErrorCode, apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { replaceMeshNodes } from "./mesh-nodes-cache";
import { PairFailureNotice } from "./PairNotices";
import { UNPAIR_REVOCATIONS_PENDING, unpairRefusal, type UnpairRefusal } from "./unpair-errors";

/**
 * Confirm unpairing a machine. Unpairing applies on every machine of the
 * mesh (`DELETE /api/mesh/nodes/{id}`), so the dialog says so; the list is
 * replaced by the one the service answers, never edited ahead of it.
 *
 * The service first tells the machine of the revocations it lacks; when it
 * cannot, it refuses (`MESH_UNPAIR_REVOCATIONS_PENDING`). The dialog then says
 * why and offers "Unpair anyway" (`?force=true`), warning that what those
 * revocations revoke may stay accepted by that machine.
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
  const [refusal, setRefusal] = useState<UnpairRefusal | null>(null);
  const unpair = useUnpairMachine({
    mutation: {
      onSuccess: (nodes: MeshNode[]) => replaceMeshNodes(queryClient, nodes),
    },
  });
  // A refusal is explained by its notice; any other failure by the line below.
  const otherError =
    unpair.isError && apiErrorCode(unpair.error) !== UNPAIR_REVOCATIONS_PENDING
      ? unpair.error
      : null;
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
      confirmText={
        refusal
          ? t("settings.machines.unpair.force", "Unpair anyway")
          : t("settings.machines.unpair.confirm", "Unpair everywhere")
      }
      onConfirm={async () => {
        try {
          await unpair.mutateAsync(
            refusal ? { id: node.id, params: { force: true } } : { id: node.id },
          );
          return true;
        } catch (error) {
          // Shown in the dialog (the refusal notice or `otherError`), which
          // stays open to unpair anyway or retry.
          const refused = unpairRefusal(error);
          if (refused) setRefusal(refused);
          return false;
        }
      }}
    >
      {refusal ? <RefusalNotice name={node.name} refusal={refusal} /> : null}
      {unpair.isPending ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t(
            "settings.machines.unpair.pending",
            "Telling {{name}} what was revoked since your last sync. This can take up to 30 seconds.",
            { name: node.name },
          )}
        </p>
      ) : null}
      {otherError ? (
        <p role="alert" className="text-xs text-destructive">
          {t("settings.machines.unpair.error", "Could not unpair it: {{error}}", {
            error: apiErrorMessage(
              otherError,
              t("settings.machines.unknownError", "unknown error"),
            ),
          })}
        </p>
      ) : null}
    </ConfirmDialog>
  );
}

/** Why the service refused, and what unpairing anyway leaves behind. */
function RefusalNotice({
  name,
  refusal,
}: {
  name: string;
  refusal: UnpairRefusal;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const title =
    refusal.pending === null
      ? t("settings.machines.unpair.refused.title", "{{name}} has missed revocations", { name })
      : t("settings.machines.unpair.refused.count", {
          name,
          count: refusal.pending,
          defaultValue_one: "{{name}} has missed {{count, number}} revocation",
          defaultValue_other: "{{name}} has missed {{count, number}} revocations",
        });
  return (
    <PairFailureNotice
      failure={{
        title,
        action:
          refusal.pending === null
            ? t(
                "settings.machines.unpair.refused.warning",
                "It could not be reached to receive them, and once unpaired it never will: phones and browsers you revoked meanwhile may stay accepted by that machine. Cancel and unpair it again while it is online, or unpair it anyway.",
              )
            : t("settings.machines.unpair.refused.warningCount", {
                count: refusal.pending,
                defaultValue_one:
                  "It could not be reached to receive it, and once unpaired it never will: a phone or browser you revoked meanwhile may stay accepted by that machine. Cancel and unpair it again while it is online, or unpair it anyway.",
                defaultValue_other:
                  "It could not be reached to receive them, and once unpaired it never will: phones and browsers you revoked meanwhile may stay accepted by that machine. Cancel and unpair it again while it is online, or unpair it anyway.",
              }),
        detail: refusal.cause,
      }}
    />
  );
}
