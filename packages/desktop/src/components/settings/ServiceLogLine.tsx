import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import type { ServiceLogView } from "@/api/telemetry";
import { SettingsSubsection } from "./SettingsSubsection";

type OffReason = Extract<ServiceLogView, { state: "off" }>["reason"];

function offMessage(t: UiTranslator, reason: OffReason): string {
  switch (reason) {
    case "starting":
      return t(
        "system.serviceLog.offStarting",
        "Service log is off: the service has not opened it yet.",
      );
    case "in_use":
      return t(
        "system.serviceLog.offInUse",
        "Service log is off: another Cadencr service is writing to its folder.",
      );
    case "open_failed":
      return t(
        "system.serviceLog.offOpenFailed",
        "Service log is off: its folder or file could not be opened.",
      );
    case "write_failed":
      return t("system.serviceLog.offWriteFailed", "Service log is off: writing to it failed.");
    case "stopped":
    case "unknown":
      return t("system.serviceLog.off", "Service log is off.");
  }
}

/** Where the service keeps its local log this run, or why it keeps none. */
export function ServiceLogLine({ status }: { status: ServiceLogView }): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <SettingsSubsection>
      <p className="text-xs text-muted-foreground break-words">
        {status.state === "active" ? (
          <>
            {t("system.serviceLog.label", "Service log:")}{" "}
            <code className="font-mono break-all">{status.path}</code>
          </>
        ) : (
          offMessage(t, status.reason)
        )}
      </p>
    </SettingsSubsection>
  );
}
