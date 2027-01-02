import type { ReactElement } from "react";
import { BotIcon } from "lucide-react";
import { formatStreamTimestamp } from "@/lib/date-utils";
import { useUiTranslation } from "@/lib/i18n/ui";

/** The sender tab of the message that sends the agent to repair its pull request. */
export function PrAutopilotSender({ sentAt }: { sentAt: string | undefined }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs">
      <BotIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      <span
        className="truncate font-medium text-foreground"
        title={t(
          "prAutopilot.sentByDescription",
          "Cadencr sent this: you turned on CI repairs for this pull request",
        )}
      >
        {t("prAutopilot.sentBy", "Automatic CI repair")}
      </span>
      {sentAt && (
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {formatStreamTimestamp(sentAt)}
        </span>
      )}
    </span>
  );
}
