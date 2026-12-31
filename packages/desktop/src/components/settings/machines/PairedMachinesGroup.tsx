import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, RefreshCw } from "lucide-react";
import { toast } from "@/lib/toast";
import { useListMeshNodes, useSyncMeshNow, type MeshNode } from "@/api/generated";
import { Button } from "@/components/ui/button";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { isBrowserRemote } from "@/lib/remote/device-token";
import { guideAnchor } from "@/lib/guides/guide-anchor";
import { useGuideMoment } from "@/lib/guides/useGuideMoment";
import { SETTINGS_ANCHORS } from "../settings-anchor-ids";
import { SettingsGroup } from "../SettingsGroup";
import { ErrorRow, LoadingRow } from "../SettingsStateRows";
import { AddMachineDialog } from "./AddMachineDialog";
import { replaceMeshNodes } from "./mesh-nodes-cache";
import { PairedMachineRow } from "./PairedMachineRow";
import { isWaiting, useKeptCode } from "./share-code";

/**
 * `app/mesh_nodes_changed` refetches the list (the app socket subscribes to
 * mesh events); this poll keeps "online" honest when nothing is sent, since a
 * machine turns offline by staying silent for 90 s.
 */
const NODES_POLL_MS = 15_000;
/** While the dialog shows a code waiting for the other machine, read often enough to see it join. */
const JOIN_POLL_MS = 5_000;

/**
 * "Machines appairées": every machine paired with this one, its state, and
 * the actions on the mesh. Pairing, unpairing and syncing are loopback-only,
 * so a paired phone or browser reads the list without them.
 */
export function PairedMachinesGroup(): React.JSX.Element {
  const { t } = useUiTranslation();
  const { minted, keep, notePaired } = useKeptCode();
  const [adding, setAdding] = useState(false);
  const query = useListMeshNodes({
    query: {
      refetchInterval: (current) =>
        adding && isWaiting(minted, current.state.data ?? []) ? JOIN_POLL_MS : NODES_POLL_MS,
    },
  });
  const host = !isBrowserRemote();
  useGuideMoment("machines", host && query.isSuccess);
  const nodes = query.data ?? [];
  const self = nodes.find((node) => node.is_self);
  const peers = nodes.filter((node) => !node.is_self);

  let body: React.ReactNode;
  if (query.isPending) {
    body = <LoadingRow label={t("settings.machines.peers.loading", "Reading paired machines…")} />;
  } else if (query.data === undefined) {
    // A failed poll keeps the last list: only a list never read is an error.
    body = (
      <ErrorRow
        label={t("settings.machines.peers.loadError", "Could not read paired machines: {{error}}", {
          error: apiErrorMessage(query.error, t("settings.machines.unknownError", "unknown error")),
        })}
      />
    );
  } else if (peers.length === 0) {
    body = <NoPeers host={host} onAdd={() => setAdding(true)} />;
  } else {
    body = (
      <ul>
        {peers.map((node, index) => (
          <PairedMachineRow
            key={node.id}
            node={node}
            self={self}
            divided={index > 0}
            canManage={host}
          />
        ))}
      </ul>
    );
  }

  return (
    <SettingsGroup
      id={SETTINGS_ANCHORS.pairedMachines}
      title={t("settings.machines.peers.title", "Paired machines")}
      description={
        host
          ? t(
              "settings.machines.peers.description",
              "Computers and cadencr serve servers paired with this one. Your devices reach each of them directly.",
            )
          : t(
              "settings.machines.peers.remoteDescription",
              "Pair and unpair machines from the CadencR app on this machine: a phone or a browser can only read this list.",
            )
      }
      action={host && peers.length > 0 ? <PeerActions onAdd={() => setAdding(true)} /> : null}
    >
      {body}
      {adding ? (
        <AddMachineDialog
          minted={minted}
          onMinted={keep}
          onPaired={(node) => notePaired(node.id)}
          onOpenChange={setAdding}
        />
      ) : null}
    </SettingsGroup>
  );
}

function PeerActions({ onAdd }: { onAdd: () => void }): React.JSX.Element {
  const { t } = useUiTranslation();
  const queryClient = useQueryClient();
  const sync = useSyncMeshNow({
    mutation: {
      onSuccess: (nodes: MeshNode[]) => replaceMeshNodes(queryClient, nodes),
      onError: (error) =>
        toast.error(t("settings.machines.peers.syncError", "Could not sync the machines"), {
          description: apiErrorMessage(error, t("settings.machines.unknownError", "unknown error")),
        }),
    },
  });
  return (
    <div {...guideAnchor("machines.paired")} className="flex items-center gap-2">
      <Button
        variant="ghost"
        size="sm"
        disabled={sync.isPending}
        aria-busy={sync.isPending}
        onClick={() => sync.mutate()}
      >
        {sync.isPending ? (
          <Loader2 className="animate-spin" aria-hidden />
        ) : (
          <RefreshCw aria-hidden />
        )}
        {t("settings.machines.peers.sync", "Sync now")}
      </Button>
      <Button variant="outline" size="sm" onClick={onAdd}>
        <Plus aria-hidden />
        {t("settings.machines.peers.add", "Add a machine")}
      </Button>
    </div>
  );
}

function NoPeers({ host, onAdd }: { host: boolean; onAdd: () => void }): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <div
      {...guideAnchor("machines.paired")}
      className="flex flex-col items-center gap-3 px-6 py-8 text-center"
    >
      <div className="space-y-1.5">
        <p className="text-sm font-semibold">
          {t("settings.machines.peers.empty.title", "No other machine yet")}
        </p>
        <p className="mx-auto max-w-md text-xs leading-snug text-muted-foreground">
          {t(
            "settings.machines.peers.empty.body",
            "Pair another computer or a cadencr serve server to run agents there too. Every paired machine knows the others, and a phone paired with one of them reaches them all.",
          )}
        </p>
      </div>
      {host ? (
        <Button size="sm" onClick={onAdd}>
          <Plus aria-hidden />
          {t("settings.machines.peers.add", "Add a machine")}
        </Button>
      ) : null}
    </div>
  );
}
