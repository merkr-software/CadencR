import { useEffect, type ReactElement } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { Radio } from "lucide-react";
import { useRemoteStatusPoll } from "@/hooks/useRemoteStatusPoll";
import { formatExactNumber } from "@/lib/format-number";
import { formattingLocale } from "@/lib/i18n/formatting-locale";
import { isBrowserRemote } from "@/lib/remote/device-token";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useRemoteStore } from "@/stores/remote-store";
import { MACHINE_DEVICES_SETTINGS_ANCHOR } from "@/lib/settings-anchors";
import { scrollToSettingsSection, showsSettingsSection } from "@/lib/settings-navigation";
import { cn } from "@/lib/utils";

/**
 * Compact remote-access control in the sidebar footer, sitting inline before the
 * version on the Settings row. The icon turns green when remote access is on and
 * shows the number of devices currently connected to this instance. It opens
 * Settings › Machines at its devices, where remote access is managed, on every
 * layout. Managing remote access is host-only, so it's hidden inside a remote
 * browser session.
 */
export function RemoteAccessButton(): ReactElement | null {
  const { t, i18n } = useUiTranslation();
  const enabled = useRemoteStore((s) => s.status?.enabled ?? false);
  const connected = useRemoteStore((s) => s.status?.connected_devices ?? 0);
  const loaded = useRemoteStore((s) => s.loaded);
  const refresh = useRemoteStore((s) => s.refresh);
  // A boolean: the always-mounted badge re-renders only on entering or
  // leaving the devices, not on every navigation.
  const onDevices = useRouterState({
    select: (state) => showsSettingsSection(state.location, MACHINE_DEVICES_SETTINGS_ANCHOR),
  });

  // Fetch status once so the icon state is accurate before Settings opens.
  // Guarded to the host shell — the control endpoints are loopback-only.
  useEffect(() => {
    if (!isBrowserRemote() && !loaded) void refresh();
  }, [loaded, refresh]);

  // Keep the connected count fresh while remote access is enabled.
  useRemoteStatusPoll(!isBrowserRemote() && enabled);

  if (isBrowserRemote()) return null;

  const locale = formattingLocale(i18n.language);
  const title = enabled
    ? t("remote.host.connected", {
        count: connected,
        formatParams: { count: { locale } },
        defaultValue: "Remote access ON — {{count, number}} devices connected",
        defaultValue_zero: "Remote access ON — {{count, number}} devices connected",
        defaultValue_one: "Remote access ON — {{count, number}} device connected",
      })
    : t("remote.host.title", "Remote access");

  return (
    <Link
      to="/settings"
      search={{ section: MACHINE_DEVICES_SETTINGS_ANCHOR }}
      data-nav-item
      // Already on the devices, the link changes nothing: scroll back to them.
      onClick={() => {
        if (onDevices) scrollToSettingsSection(MACHINE_DEVICES_SETTINGS_ANCHOR);
      }}
      title={title}
      aria-label={title}
      className={cn(
        "flex shrink-0 items-center gap-1 rounded-[var(--radius-pill)] border border-transparent px-2 py-0.5 phone:min-h-11 phone:min-w-11 phone:justify-center",
        "text-[10px] text-muted-foreground transition-colors tabular-nums",
        "hover:border-border hover:bg-accent hover:text-foreground",
        "focus-visible:border-border focus-visible:bg-accent focus-visible:outline-none",
      )}
    >
      <Radio
        className={cn("size-3.5 shrink-0", enabled && "text-[var(--acc-green)]")}
        aria-hidden
      />
      {enabled ? <span>{formatExactNumber(connected, locale)}</span> : null}
    </Link>
  );
}
