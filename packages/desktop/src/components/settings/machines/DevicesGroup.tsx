import { useEffect } from "react";
import { Loader2 } from "lucide-react";
import type { RemoteStatus } from "@/api/generated";
import { RemotePairSection } from "@/components/remote/RemotePairSection";
import { Switch } from "@/components/ui/switch";
import { useRemoteStatusPoll } from "@/hooks/useRemoteStatusPoll";
import { desktopBridge } from "@/lib/desktop-bridge";
import { useUiTranslation } from "@/lib/i18n/ui";
import { canPreventHostSleep, useRemotePreventSleep } from "@/lib/remote/sleep-prevention";
import { useRemoteDialogError, useRemoteStore } from "@/stores/remote-store";
import { guideAnchor } from "@/lib/guides/guide-anchor";
import { useGuideMoment } from "@/lib/guides/useGuideMoment";
import { SETTINGS_ANCHORS } from "../settings-anchor-ids";
import { SettingsGroup } from "../SettingsGroup";
import { SettingsRow } from "../SettingsRow";
import { LoadingRow } from "../SettingsStateRows";
import { DeviceList } from "./DeviceList";

/**
 * "Appareils": remote access (the switch), the phone pairing QR exactly as
 * the remote access dialog showed it, the devices paired with this machine,
 * and keeping the computer awake. Host only: `/api/remote/*` is loopback.
 */
export function DevicesGroup(): React.JSX.Element {
  const { t } = useUiTranslation();
  const status = useRemoteStore((s) => s.status);
  const loaded = useRemoteStore((s) => s.loaded);
  const phase = useRemoteStore((s) => s.phase);
  const refresh = useRemoteStore((s) => s.refresh);
  const clearError = useRemoteStore((s) => s.clearError);
  const error = useRemoteDialogError();

  // A failure from an earlier visit is not this one's.
  useEffect(() => {
    clearError();
    void refresh();
  }, [clearError, refresh]);
  // Devices connecting and leaving, shared with the sidebar badge's poll;
  // also while the status is unknown, so a failed first read is retried.
  useRemoteStatusPoll(status === null || status.enabled);

  useGuideMoment("phone", loaded && status !== null);

  let body: React.ReactNode;
  if (!loaded || !status) {
    body =
      phase === "loading" || !error ? (
        <LoadingRow label={t("remote.host.checking", "Checking remote access…")} />
      ) : null;
  } else {
    body = (
      <>
        <div {...guideAnchor("machines.devices")}>
          <RemoteAccessRow status={status} />
        </div>
        {status.enabled ? (
          <>
            <div className="border-t border-border px-5 py-4">
              <RemotePairSection status={status} />
            </div>
            <div className="border-t border-border">
              <DeviceList devices={status.devices} />
            </div>
          </>
        ) : null}
        {canPreventHostSleep(desktopBridge.isElectron, false) ? <KeepAwakeRow /> : null}
      </>
    );
  }

  return (
    <SettingsGroup
      id={SETTINGS_ANCHORS.machineDevices}
      title={t("settings.machines.devices.title", "Devices")}
      description={t(
        "settings.machines.devices.description",
        "Phones, tablets and browsers that follow and drive this machine's agents. A device paired here also reaches your other machines.",
      )}
    >
      {body}
      {error ? (
        <p
          role="alert"
          className="border-t border-border px-5 py-3 text-xs text-destructive first:border-t-0"
        >
          {error}
        </p>
      ) : null}
    </SettingsGroup>
  );
}

/** The remote access switch, with how many devices are paired and connected. */
function RemoteAccessRow({ status }: { status: RemoteStatus }): React.JSX.Element {
  const { t } = useUiTranslation();
  const phase = useRemoteStore((s) => s.phase);
  const enable = useRemoteStore((s) => s.enable);
  const disable = useRemoteStore((s) => s.disable);
  let description: string;
  if (!status.enabled) {
    description = t(
      "settings.machines.devices.off",
      "Turn it on to pair a phone or a browser, and to let your other machines connect to this one. A paired device gets full access to this workspace: turn it on only on networks you trust.",
    );
  } else if (status.devices.length === 0) {
    description = t("remote.host.status.noDevices", "No device paired yet");
  } else {
    description = t("remote.host.status.devices", {
      count: status.devices.length,
      connected: status.connected_devices,
      defaultValue_one: "{{count, number}} device paired · {{connected, number}} connected",
      defaultValue_other: "{{count, number}} devices paired · {{connected, number}} connected",
    });
  }
  return (
    <SettingsRow
      label={t("remote.host.title", "Remote access")}
      description={description}
      control={
        <span className="flex items-center gap-2">
          {phase === "mutating" ? (
            <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />
          ) : null}
          <Switch
            checked={status.enabled}
            disabled={phase !== "idle"}
            onCheckedChange={(next) => void (next ? enable() : disable())}
            aria-label={t("remote.host.title", "Remote access")}
          />
        </span>
      }
    />
  );
}

/**
 * Keep the host awake while hosting. Desktop host only (a paired browser has
 * no blocker to hold); the blocker is held only while remote access is on
 * (see `useRemoteSleepGuard`).
 */
function KeepAwakeRow(): React.JSX.Element {
  const { t } = useUiTranslation();
  const [preventSleep, setPreventSleep] = useRemotePreventSleep();
  const label = t("remote.host.keepAwake.title", "Keep this computer awake");
  return (
    <SettingsRow
      divided
      label={label}
      description={t(
        "remote.host.keepAwake.description",
        "While remote access is on. The screen can still lock; closing the lid or a low battery still puts it to sleep.",
      )}
      control={
        <Switch checked={preventSleep} onCheckedChange={setPreventSleep} aria-label={label} />
      }
    />
  );
}
