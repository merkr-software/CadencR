import { useState } from "react";
import { Trash2 } from "lucide-react";
import { useListMeshNodes, type RemoteDevice } from "@/api/generated";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { deviceLabel, formatRemoteAge } from "@/components/remote/remote-ui";
import { formattingLocale } from "@/lib/i18n/formatting-locale";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useRemoteError, useRemoteStore } from "@/stores/remote-store";
import { cn } from "@/lib/utils";
import { ReadyDot } from "./CapabilityState";

/**
 * The phones, tablets and browsers paired with this machine, each with
 * whether it is connected, the machine it paired through, and Revoke. A
 * device keeps one identity on every machine, so revoking it here signs it
 * out of all of them (the confirmation says so); the row leaves once the
 * service answers.
 */
export function DeviceList({ devices }: { devices: RemoteDevice[] }): React.JSX.Element {
  const { t } = useUiTranslation();
  const nodes = useListMeshNodes();
  const machineName = (id: string): string =>
    nodes.data?.find((node) => node.id === id)?.name ?? id.slice(0, 8);
  if (devices.length === 0) {
    return (
      <p className="px-5 py-4 text-xs text-muted-foreground">
        {t(
          "settings.machines.devices.empty",
          "No device paired yet. Scan the code above with a phone to add one.",
        )}
      </p>
    );
  }
  return (
    <ul>
      {devices.map((device, index) => (
        <DeviceRow
          key={device.id}
          device={device}
          divided={index > 0}
          provisionedBy={device.provisioned_by ? machineName(device.provisioned_by) : null}
        />
      ))}
    </ul>
  );
}

function DeviceRow({
  device,
  divided,
  provisionedBy,
}: {
  device: RemoteDevice;
  divided: boolean;
  provisionedBy: string | null;
}): React.JSX.Element {
  const { t, i18n } = useUiTranslation();
  const locale = formattingLocale(i18n.language);
  const label = deviceLabel(device, t);
  const [confirming, setConfirming] = useState(false);
  const pairedAt = formatRemoteAge(device.created_at, t, locale);
  return (
    <li
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-3",
        divided && "border-t border-border",
      )}
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex items-center gap-2">
          {device.connected ? <ReadyDot /> : null}
          <span className="truncate text-sm font-medium">{label}</span>
        </div>
        <p className="text-xs text-muted-foreground">
          {device.connected
            ? t(
                "settings.machines.devices.connectedPaired",
                "Connected now · paired {{pairedAt}}",
                {
                  pairedAt,
                },
              )
            : t("remote.devices.timestamps", "Last seen {{lastSeen}} · paired {{pairedAt}}", {
                lastSeen: formatRemoteAge(device.last_seen_at, t, locale),
                pairedAt,
              })}
          {provisionedBy
            ? ` · ${t("settings.machines.devices.provisionedBy", "added through {{machine}}", {
                machine: provisionedBy,
              })}`
            : null}
        </p>
      </div>
      <Button
        variant="ghost"
        size="sm"
        className="text-[var(--acc-red)] hover:bg-[var(--acc-red)]/10 hover:text-[var(--acc-red)]"
        aria-label={t("remote.devices.revokeNamed", "Revoke {{name}}", { name: label })}
        onClick={() => setConfirming(true)}
      >
        <Trash2 aria-hidden />
        {t("remote.devices.revoke", "Revoke")}
      </Button>
      {confirming ? (
        <RevokeDeviceDialog device={device} label={label} onOpenChange={setConfirming} />
      ) : null}
    </li>
  );
}

function RevokeDeviceDialog({
  device,
  label,
  onOpenChange,
}: {
  device: RemoteDevice;
  label: string;
  onOpenChange: (open: boolean) => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const revokeDevice = useRemoteStore((s) => s.revokeDevice);
  const busy = useRemoteStore((s) => s.phase === "mutating");
  const error = useRemoteError();
  // The store's error may predate this dialog: show only this revoke's.
  const [failed, setFailed] = useState(false);
  return (
    <ConfirmDialog
      open
      onOpenChange={onOpenChange}
      variant="destructive"
      busy={busy}
      title={t("settings.machines.devices.revoke.title", "Revoke {{name}}?", { name: label })}
      description={t(
        "settings.machines.devices.revoke.description",
        "It is signed out of every one of your machines, not only this one, and cannot reconnect until it pairs again.",
      )}
      confirmText={t("settings.machines.devices.revoke.confirm", "Revoke everywhere")}
      onConfirm={async () => {
        await revokeDevice(device.id);
        // The store keeps a failure in `error`, shown here; the dialog stays open.
        const ok = useRemoteStore.getState().error === null;
        setFailed(!ok);
        return ok;
      }}
    >
      {failed && error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </ConfirmDialog>
  );
}
