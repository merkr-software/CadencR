import { RemoteActivitySection } from "@/components/remote/RemoteActivitySection";
import { RemoteLanSection } from "@/components/remote/RemoteLanSection";
import { RemoteTunnelSection } from "@/components/remote/RemoteTunnelSection";
import { RemoteDisclosure } from "@/components/remote/remote-ui";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useRemoteStore } from "@/stores/remote-store";
import { SETTINGS_ANCHORS } from "../settings-anchor-ids";
import { SettingsGroup } from "../SettingsGroup";
import { LoadingRow } from "../SettingsStateRows";

/**
 * What is reference rather than routine, folded away: this machine's
 * addresses and certificate, a tunnel to use it away from home, and the
 * remote access activity. Host only, like the rest of `/api/remote/*`.
 */
export function RemoteAccessDetailsGroup(): React.JSX.Element {
  const { t } = useUiTranslation();
  const status = useRemoteStore((s) => s.status);
  return (
    <SettingsGroup
      id={SETTINGS_ANCHORS.remoteAccessDetails}
      title={t("settings.machines.remoteDetails.title", "Remote access details")}
      bare={status !== null}
    >
      {status ? (
        <div className="space-y-2">
          <RemoteDisclosure
            title={t("remote.host.sections.addresses", "Addresses and certificate")}
          >
            <RemoteLanSection status={status} />
          </RemoteDisclosure>
          <RemoteDisclosure title={t("remote.host.sections.awayFromHome", "Use it away from home")}>
            <RemoteTunnelSection status={status} />
          </RemoteDisclosure>
          <RemoteDisclosure title={t("remote.host.sections.activity", "Recent activity")}>
            <RemoteActivitySection status={status} />
          </RemoteDisclosure>
        </div>
      ) : (
        <LoadingRow label={t("remote.host.checking", "Checking remote access…")} />
      )}
    </SettingsGroup>
  );
}
