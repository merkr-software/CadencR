import { localizedToastText } from "@/lib/i18n/toast-text";
import { translateUi as t, UiTrans } from "@/lib/i18n/ui";
import { toast } from "@/lib/toast";
import { desktopBridge } from "@/lib/desktop-bridge";
import { newerDatabaseRecoveryDetail, type ServiceStatus } from "@/shared/service-status";

const TOAST_ID = "service-status";

let announced = false;

/** The exit line, plus the service's last words when it printed any. */
export function serviceDownSummary(detail: string): string {
  const lines = detail
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line !== "Last log lines:");
  if (lines.length <= 1)
    return lines[0] ?? t("system.service.stoppedUnexpectedly", "The service stopped unexpectedly.");
  return `${lines[0]} ${lines[lines.length - 1]}`;
}

function restartService(): void {
  // Main publishes each stage, failures included; only a refusal lands here.
  desktopBridge.restartService().catch((error: unknown) =>
    showServiceStatus({
      state: "down",
      detail: error instanceof Error ? error.message : String(error),
    }),
  );
}

/**
 * The packaged service's state as one staged toast: why it stopped with a
 * Restart action, the restart in progress, then that it is back.
 */
export function showServiceStatus(status: ServiceStatus): void {
  if (status.state === "running") {
    if (!announced) return;
    announced = false;
    toast.success(
      <UiTrans
        i18nKey="system.service.runningAgain"
        defaults="Cadencr's service is running again"
      />,
      {
        id: TOAST_ID,
      },
    );
    return;
  }
  announced = true;
  if (status.state === "restarting") {
    toast.loading(
      <UiTrans i18nKey="system.service.restarting" defaults="Restarting Cadencr's service…" />,
      {
        id: TOAST_ID,
      },
    );
    return;
  }
  toast.error(<UiTrans i18nKey="system.service.stopped" defaults="Cadencr's service stopped" />, {
    id: TOAST_ID,
    description: localizedToastText((t) =>
      t("system.service.downDetail", "{{reason}} Cadencr can't reach it until it restarts.", {
        reason:
          status.reason === "newer-database"
            ? newerDatabaseRecoveryDetail()
            : serviceDownSummary(status.detail),
      }),
    ),
    duration: Number.POSITIVE_INFINITY,
    action: {
      label: <UiTrans i18nKey="system.service.restart" defaults="Restart" />,
      onClick: (event) => {
        // The next stage takes its place once the main process publishes it.
        event.preventDefault();
        restartService();
      },
    },
  });
}

export function resetServiceStatusToastForTests(): void {
  announced = false;
}
