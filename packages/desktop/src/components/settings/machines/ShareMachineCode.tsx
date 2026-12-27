import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import {
  getListMeshNodesQueryKey,
  useCreateMachinePairingCode,
  useListMeshNodes,
  type MeshNode,
} from "@/api/generated";
import { Button } from "@/components/ui/button";
import { apiErrorCode } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useRemoteError, useRemoteStore } from "@/stores/remote-store";
import { MachineCodeCard } from "./MachineCodeCard";
import { isWaiting, type MintedCode } from "./share-code";
import { PairFailureNotice } from "./PairNotices";
import { pairFailure } from "./pair-errors";

/**
 * "Add this machine to another": make a one-time code here
 * (`POST /api/mesh/pairing-code`) for the other machine to paste. The other
 * machine connects to this one, so remote access must be on: when it is off,
 * offer to turn it on and make the code right after. A code still waiting is
 * shown again rather than replaced, since a new code invalidates it.
 */
export function ShareMachineCode({
  minted,
  onMinted,
}: {
  minted: MintedCode | null;
  onMinted: (minted: MintedCode) => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const queryClient = useQueryClient();
  const nodes = useListMeshNodes();
  const mint = useCreateMachinePairingCode({
    mutation: {
      onSuccess: (pairing) => {
        const listed = queryClient.getQueryData<MeshNode[]>(getListMeshNodesQueryKey());
        onMinted({
          pairing,
          expiresAt: Date.now() + pairing.expires_in_secs * 1000,
          knownIds: listed ? new Set(listed.map((node) => node.id)) : null,
        });
      },
    },
  });
  // Read once, at opening: a code that is still waiting is kept.
  const [needsCode] = useState(
    () =>
      !isWaiting(minted, queryClient.getQueryData<MeshNode[]>(getListMeshNodesQueryKey()) ?? []),
  );
  // One code per opening; StrictMode's second effect keeps the ref.
  const started = useRef(false);
  const { mutate } = mint;
  useEffect(() => {
    if (started.current || !needsCode) return;
    started.current = true;
    mutate();
  }, [mutate, needsCode]);

  if (mint.isPending || (mint.isIdle && needsCode)) {
    return (
      <p role="status" className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        {t("settings.machines.add.share.minting", "Making a code…")}
      </p>
    );
  }
  if (mint.isError && apiErrorCode(mint.error) === "MESH_PAIRING_REMOTE_DISABLED") {
    return <RemoteAccessOff onEnabled={() => mutate()} />;
  }
  if (mint.isError) {
    return (
      <PairFailureNotice failure={pairFailure(mint.error, t)}>
        <Button size="sm" variant="outline" onClick={() => mutate()}>
          {t("settings.machines.add.retry", "Try again")}
        </Button>
      </PairFailureNotice>
    );
  }
  if (!minted) {
    return (
      <Button size="sm" onClick={() => mutate()}>
        {t("settings.machines.add.share.make", "Make a code")}
      </Button>
    );
  }
  return <MachineCodeCard minted={minted} nodes={nodes.data ?? []} onRenew={() => mutate()} />;
}

function RemoteAccessOff({ onEnabled }: { onEnabled: () => void }): React.JSX.Element {
  const { t } = useUiTranslation();
  const enable = useRemoteStore((s) => s.enable);
  const phase = useRemoteStore((s) => s.phase);
  const error = useRemoteError();
  // The store keeps an older failure too: show only this attempt's.
  const [failed, setFailed] = useState(false);
  const turnOn = async (): Promise<void> => {
    setFailed(false);
    await enable();
    // The store reports a failure in `error`, shown below.
    if (useRemoteStore.getState().status?.enabled) onEnabled();
    else setFailed(true);
  };
  return (
    <div className="space-y-3 rounded-lg border border-border bg-card px-4 py-4">
      <div className="space-y-1">
        <p className="text-sm font-semibold">
          {t("settings.machines.add.share.remoteOff.title", "Turn on remote access first")}
        </p>
        <p className="text-xs leading-snug text-muted-foreground">
          {t(
            "settings.machines.add.share.remoteOff.body",
            "The other machine connects to this one, so this one must accept connections. A paired machine or device gets full access to this workspace: turn it on only on networks you trust.",
          )}
        </p>
      </div>
      <Button size="sm" disabled={phase !== "idle"} onClick={() => void turnOn()}>
        {phase === "mutating" ? <Loader2 className="animate-spin" aria-hidden /> : null}
        {t("settings.machines.add.share.remoteOff.enable", "Turn on remote access and make a code")}
      </Button>
      {failed && error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
