import type { ReactElement } from "react";
import { useGetFeature } from "@/api/generated";
import { RowDetailsMessages } from "@/components/row-details/RowDetailsMessages";
import { useFeatureRowDetails } from "@/hooks/useFeatureRowDetails";
import { useFeatureRowSummary } from "@/hooks/useFeatureRowSummary";
import { useUiTranslation } from "@/lib/i18n/ui";
import { HomeSection, type HomeSectionProps } from "./HomeSection";

/** Where the conversation stands, in its own words. */
export function HomeMessages({ conversation, navigation }: HomeSectionProps): ReactElement {
  const { t } = useUiTranslation();
  const { featureId, state, active } = conversation;
  const summary = useFeatureRowSummary(featureId, state, true, active);
  const details = useFeatureRowDetails(featureId, state, active);
  const provider = useGetFeature(featureId, {
    query: { select: (feature) => feature.runtime_provider ?? null },
  });
  return (
    <HomeSection
      id="messages"
      openLabel={t("workspace.home.showInConversation", "Show the conversation")}
      onOpen={navigation.showAgent}
    >
      <div className="pl-6 text-[12.5px] [&>section]:gap-1 [&>section]:px-0 [&>section]:pt-1.5 [&>section]:pb-2">
        <RowDetailsMessages summary={summary} details={details} providerId={provider.data} />
      </div>
    </HomeSection>
  );
}
