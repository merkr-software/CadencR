import { useState } from "react";
import { ChevronRight, CircleAlert, Unlink } from "lucide-react";
import type { MeshNode } from "@/api/generated";
import { Button } from "@/components/ui/button";
import { useNow } from "@/hooks/useNow";
import { CopyIconButton, formatRemoteAge } from "@/components/remote/remote-ui";
import { formattingLocale } from "@/lib/i18n/formatting-locale";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { operatingSystemLabel } from "./machine-labels";
import { hasVersionMismatch, lastErrorMessage } from "./mesh-node-summary";
import { ReadyDot } from "./CapabilityState";
import { MachineCapabilitySummary } from "./MachineCapabilitySummary";
import { UnpairMachineDialog } from "./UnpairMachineDialog";

/**
 * One paired machine: its name and reachability, what it runs (system,
 * version, providers), why the last call to it failed, its addresses on
 * demand, and Unpair on the machine's own desktop.
 */
export function PairedMachineRow({
  node,
  self,
  divided,
  canManage,
}: {
  node: MeshNode;
  self: MeshNode | undefined;
  divided: boolean;
  canManage: boolean;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const [showUrls, setShowUrls] = useState(false);
  const [unpairing, setUnpairing] = useState(false);
  const mismatch = hasVersionMismatch(node, self);
  return (
    <li
      data-machine-id={node.id}
      className={cn(
        "flex flex-wrap items-start gap-x-6 gap-y-3 px-5 py-4",
        divided && "border-t border-border",
      )}
    >
      <div className="min-w-[min(15rem,100%)] flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <ReachabilityDot online={node.online} />
          <span className="min-w-0 truncate text-sm font-medium leading-tight">{node.name}</span>
          {node.headless ? (
            <span className="rounded-[var(--radius-sm)] border border-border px-1.5 py-px text-[11px] font-medium text-muted-foreground">
              {t("settings.machines.peers.headless", "Headless")}
            </span>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground">
          <Reachability node={node} />
          {" · "}
          {operatingSystemLabel(node.os, t)} · {node.arch}
          {" · "}
          <span className={cn("font-mono", mismatch && "text-[var(--acc-yellow)]")}>
            CadencR {node.cadencr_version}
          </span>
        </p>
        {mismatch && self ? (
          <p className="flex items-start gap-1.5 text-xs text-[var(--acc-yellow)]">
            <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
            {t(
              "settings.machines.peers.versionMismatch",
              "This machine runs CadencR {{version}}. Update both to the same version so they understand each other.",
              { version: self.cadencr_version },
            )}
          </p>
        ) : null}
        <MachineCapabilitySummary capabilities={node.capabilities ?? null} />
        {node.last_error ? (
          <p
            className="flex items-start gap-1.5 text-xs text-[var(--acc-red)]"
            title={node.last_error}
          >
            <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
            {lastErrorMessage(node.last_error, t)}
          </p>
        ) : null}
        {showUrls ? <MachineUrls urls={node.urls} /> : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={showUrls}
          onClick={() => setShowUrls((open) => !open)}
        >
          <ChevronRight
            className={cn("transition-transform duration-150", showUrls && "rotate-90")}
            aria-hidden
          />
          {t("settings.machines.peers.addresses", "Addresses")}
        </Button>
        {canManage ? (
          <Button
            variant="ghost"
            size="sm"
            className="text-[var(--acc-red)] hover:bg-[var(--acc-red)]/10 hover:text-[var(--acc-red)]"
            aria-label={t("settings.machines.peers.unpairNamed", "Unpair {{name}}", {
              name: node.name,
            })}
            onClick={() => setUnpairing(true)}
          >
            <Unlink aria-hidden />
            {t("settings.machines.peers.unpair", "Unpair")}
          </Button>
        ) : null}
      </div>
      {unpairing ? <UnpairMachineDialog node={node} onOpenChange={setUnpairing} /> : null}
    </li>
  );
}

/** The ready dot (`--acc-green`) while it answers; a hollow muted ring when not. */
function ReachabilityDot({ online }: { online: boolean }): React.JSX.Element {
  return online ? (
    <ReadyDot />
  ) : (
    <span aria-hidden className="size-2 shrink-0 rounded-full border border-muted-foreground" />
  );
}

function Reachability({ node }: { node: MeshNode }): React.JSX.Element {
  const { t } = useUiTranslation();
  if (node.online) {
    return <span className="text-foreground">{t("settings.machines.peers.online", "Online")}</span>;
  }
  if (!node.last_seen_at) {
    return <span>{t("settings.machines.peers.neverSeen", "Offline, never reached")}</span>;
  }
  return <OfflineSince lastSeenAt={node.last_seen_at} />;
}

/** Ticks on its own: a list refetch that changes nothing re-renders nothing. */
function OfflineSince({ lastSeenAt }: { lastSeenAt: string }): React.JSX.Element {
  const { t, i18n } = useUiTranslation();
  useNow(true, 30_000);
  return (
    <span>
      {t("settings.machines.peers.offlineSeen", "Offline, seen {{age}}", {
        age: formatRemoteAge(lastSeenAt, t, formattingLocale(i18n.language)),
      })}
    </span>
  );
}

function MachineUrls({ urls }: { urls: string[] }): React.JSX.Element {
  const { t } = useUiTranslation();
  if (urls.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        {t(
          "settings.machines.peers.noAddresses",
          "No address: its remote access is off. It still reaches this machine on its own.",
        )}
      </p>
    );
  }
  return (
    <ul className="space-y-1">
      {urls.map((url) => (
        <li key={url} className="flex items-center gap-1">
          <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{url}</span>
          <CopyIconButton
            value={url}
            successLabel={t("settings.machines.peers.addressCopied", "Address copied")}
          />
        </li>
      ))}
    </ul>
  );
}
