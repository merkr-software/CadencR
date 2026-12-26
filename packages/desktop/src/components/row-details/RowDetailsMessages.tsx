import type { ReactElement } from "react";
import { UserIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import type { useFeatureRowDetails } from "@/hooks/useFeatureRowDetails";
import { useUiTranslation } from "@/lib/i18n/ui";
import { ProviderIcon } from "@/lib/provider-icons";
import type { RowSummary } from "@/lib/sidebar-row-summary";
import { DetailsSection } from "./DetailsSection";

/**
 * Where the conversation stands, in its own words: the last text the agent
 * wrote (never its thinking), then what the user last asked. Each is cut to a
 * few lines: the conversation is where they are read in full.
 */
export function RowDetailsMessages({
  summary,
  details: { data, error, isLoading },
  providerId,
}: {
  summary: RowSummary | undefined;
  details: ReturnType<typeof useFeatureRowDetails>;
  providerId: string | null | undefined;
}): ReactElement {
  const { t } = useUiTranslation();
  // The row's own preview until the longer one is there.
  const agentMessage = data?.agentMessage ?? summary?.preview;
  return (
    <>
      {/* Without an answer, whether there is one is not known: the error above says so. */}
      {(agentMessage || !(summary?.error || error)) && (
        <DetailsSection
          title={t("sidebar.details.agentMessage", "Agent's last message")}
          icon={<ProviderIcon providerId={providerId} alt="" className="size-3.5 rounded-sm" />}
        >
          {agentMessage ? (
            <p className="line-clamp-4 leading-5 break-words whitespace-pre-line text-foreground/90">
              {agentMessage}
            </p>
          ) : !summary || isLoading ? (
            <div className="flex flex-col gap-1.5 py-1">
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-2/3" />
            </div>
          ) : (
            <p className="leading-5 text-muted-foreground">
              {t("sidebar.featureRowSummaryParts.noReply", "No message yet")}
            </p>
          )}
        </DetailsSection>
      )}
      {data?.userMessage && (
        <DetailsSection
          title={t("sidebar.details.userMessage", "Your last message")}
          icon={<UserIcon aria-hidden className="size-3.5" />}
        >
          <p className="line-clamp-3 leading-5 break-words whitespace-pre-line text-foreground/75">
            {data.userMessage}
          </p>
        </DetailsSection>
      )}
    </>
  );
}
