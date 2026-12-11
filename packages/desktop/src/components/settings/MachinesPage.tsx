import { useGetSelfNode } from "@/api/generated";
import { Button } from "@/components/ui/button";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { isBrowserRemote } from "@/lib/remote/device-token";
import { useRemoteDialogStore } from "@/stores/remote-dialog-store";
import { MachineCapabilitiesGroup } from "./machines/MachineCapabilitiesGroup";
import { SETTINGS_ANCHORS } from "./settings-anchor-ids";
import { ThisMachineGroup } from "./machines/ThisMachineGroup";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsPageSection } from "./SettingsPageSection";
import { SettingsRow } from "./SettingsRow";
import { ErrorRow, LoadingRow } from "./SettingsStateRows";

/**
 * Settings › Machines: this CadencR machine as its other machines and paired
 * devices see it, its name and what it can run. Peers join this page once
 * machines pair; remote access (pairing phones and browsers) opens from here.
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
      {isBrowserRemote() ? null : <RemoteAccessGroup />}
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

function RemoteAccessGroup(): React.JSX.Element {
  const { t } = useUiTranslation();
  const openDialog = useRemoteDialogStore((s) => s.openDialog);
  return (
    <SettingsGroup title={t("settings.machines.remote.title", "Phones and browsers")}>
      <SettingsRow
        label={t("settings.machines.remote.label", "Remote access")}
        description={t(
          "settings.machines.remote.description",
          "Pair a phone or a browser to follow and drive this machine's agents.",
        )}
        control={
          <Button variant="outline" size="sm" onClick={() => openDialog()}>
            {t("settings.machines.remote.open", "Open remote access")}
          </Button>
        }
      />
    </SettingsGroup>
  );
}
