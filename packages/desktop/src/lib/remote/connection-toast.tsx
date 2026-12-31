import { toast } from "@/lib/toast";
import { translateUi, UiTrans } from "@/lib/i18n/ui";
import { apiErrorMessage } from "@/lib/api-errors";
import { MACHINE_DEVICES_SETTINGS_ANCHOR } from "@/lib/settings-anchors";
import { openSettingsSection } from "@/lib/settings-navigation";
import { z } from "zod";

/** `app/remote_connected`: a paired device arrived on this computer. */
const remoteConnectedSchema = z.object({
  device_id: z.number(),
  label: z.string().nullable(),
});

/** Settings › Machines, scrolled to its devices. */
function openMachineDevices(): void {
  openSettingsSection(MACHINE_DEVICES_SETTINGS_ANCHOR).catch((error: unknown) => {
    toast.error(translateUi("remote.connection.openError", "Could not open the devices"), {
      description: apiErrorMessage(error, String(error)),
    });
  });
}

/**
 * Say which device arrived. The service only announces a device that was away
 * for hours (`LiveSessions::register`), and each device keeps one toast here,
 * so coming back to the computer never finds a pile of them. Only the host
 * receives the event: a remote browser never does.
 */
export function showRemoteConnectedToast(payload: unknown): void {
  const { data } = remoteConnectedSchema.safeParse(payload);
  toast(
    data?.label ? (
      <UiTrans
        i18nKey="remote.connection.namedDeviceConnected"
        defaults="{{name}} connected"
        values={{ name: data.label }}
      />
    ) : (
      <UiTrans i18nKey="remote.connection.unnamedDeviceConnected" defaults="A device connected" />
    ),
    {
      id: `remote-connected:${data?.device_id ?? "unknown"}`,
      action: {
        label: <UiTrans i18nKey="remote.connection.viewDevices" defaults="View devices" />,
        onClick: openMachineDevices,
      },
    },
  );
}
