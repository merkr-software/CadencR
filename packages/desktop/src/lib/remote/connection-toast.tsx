import { toast } from "sonner";
import { translateUi, UiTrans } from "@/lib/i18n/ui";
import { apiErrorMessage } from "@/lib/api-errors";
import { MACHINE_DEVICES_SETTINGS_ANCHOR } from "@/lib/settings-anchors";
import { openSettingsSection } from "@/lib/settings-navigation";

/** Settings › Machines, scrolled to its devices. */
function openMachineDevices(): void {
  openSettingsSection(MACHINE_DEVICES_SETTINGS_ANCHOR).catch((error: unknown) => {
    toast.error(translateUi("remote.connection.openError", "Could not open the devices"), {
      description: apiErrorMessage(error, String(error)),
    });
  });
}

/**
 * Show the "device connected" toast on the host. Fired from the
 * `app/remote_connected` WS event, which the backend emits exactly once per
 * device-connection (deduped at the live-session registry), so there's no
 * per-render / per-poll / replay spam to guard against here. Host-only by
 * construction: only the host subscribes to `remote_events` (see
 * `session-status-store`), so a remote browser never receives this event.
 */
export function showRemoteConnectedToast(): void {
  toast(<UiTrans i18nKey="remote.activity.deviceConnected" defaults="Device connected" />, {
    description: (
      <UiTrans
        i18nKey="remote.connection.deviceConnectedDetail"
        defaults="A remote device connected to this computer."
      />
    ),
    action: {
      label: <UiTrans i18nKey="remote.connection.viewDevices" defaults="View devices" />,
      onClick: openMachineDevices,
    },
  });
}
