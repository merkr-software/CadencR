import { useGetSelfNode } from "@/api/generated";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { isBrowserRemote } from "@/lib/remote/device-token";
import { DevicesGroup } from "./machines/DevicesGroup";
import { MachineCapabilitiesGroup } from "./machines/MachineCapabilitiesGroup";
import { PairedMachinesGroup } from "./machines/PairedMachinesGroup";
import { RemoteAccessDetailsGroup } from "./machines/RemoteAccessDetailsGroup";
import { SETTINGS_ANCHORS } from "./settings-anchor-ids";
import { ThisMachineGroup } from "./machines/ThisMachineGroup";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsPageSection } from "./SettingsPageSection";
import { ErrorRow, LoadingRow } from "./SettingsStateRows";

/**
 * Settings › Machines: every machine and device in one place. This machine
 * (its name and what it can run), the machines paired with it, the devices
 * paired with it (remote access and the phone QR), then remote access details
 * folded away. Pairing and remote access are loopback-only: a paired phone or
 * browser reads this machine and its peers, and is told where to manage the
 * rest.
 */
export function MachinesPage(): React.JSX.Element {
  const query = useGetSelfNode();
  return (
    <SettingsPageSection pageId="machines">
      {query.data ? (
        <>
          <ThisMachineGroup node={query.data} />
          <MachineCapabilitiesGroup node={query.data} />
        </>
      ) : (
        <PendingMachineGroups error={query.isError ? query.error : null} />
      )}
      <PairedMachinesGroup />
      {isBrowserRemote() ? (
        <RemoteClientDevicesGroup />
      ) : (
        <>
          <DevicesGroup />
          <RemoteAccessDetailsGroup />
        </>
      )}
    </SettingsPageSection>
  );
}

/**
 * Both groups, with their search anchors, while this machine is read: a
 * search result can scroll to them before the answer arrives.
 */
function PendingMachineGroups({ error }: { error: unknown }): React.JSX.Element {
  const { t } = useUiTranslation();
  const failed = error !== null;
  return (
    <>
      <SettingsGroup
        id={SETTINGS_ANCHORS.machineName}
        title={t("settings.machines.self.title", "This machine")}
      >
        {failed ? (
          <ErrorRow
            label={t("settings.machines.loadError", "Could not read this machine: {{error}}", {
              error: apiErrorMessage(error, t("settings.machines.unknownError", "unknown error")),
            })}
          />
        ) : (
          <LoadingRow
            label={t("settings.machines.loading", "Reading this machine's description…")}
          />
        )}
      </SettingsGroup>
      <SettingsGroup
        id={SETTINGS_ANCHORS.machineCapabilities}
        title={t("settings.machines.capabilities.title", "What it can run")}
      >
        {failed ? (
          <ErrorRow
            label={t(
              "settings.machines.capabilities.unavailable",
              "Unavailable until this machine can be read.",
            )}
          />
        ) : (
          <LoadingRow
            label={t("settings.machines.capabilities.probing", "Checking agent providers and Git…")}
          />
        )}
      </SettingsGroup>
    </>
  );
}

/** On a paired phone or browser: devices are managed on the machine's desktop. */
function RemoteClientDevicesGroup(): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <SettingsGroup
      id={SETTINGS_ANCHORS.machineDevices}
      title={t("settings.machines.devices.title", "Devices")}
    >
      <p className="px-5 py-4 text-xs leading-snug text-muted-foreground">
        {t(
          "settings.machines.devices.remoteClient",
          "Pair, list and revoke devices from the CadencR app on this machine. Revoking a device there signs it out of every machine.",
        )}
      </p>
    </SettingsGroup>
  );
}
