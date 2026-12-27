import type { ReactElement } from "react";
import type { Feature } from "@/api/generated";
import { ConversationResources } from "@/components/ConversationResources";
import { useAgentIdentity } from "@/hooks/useAgentIdentity";
import { useFeatureRowDetails } from "@/hooks/useFeatureRowDetails";
import { useFeatureRowSummary } from "@/hooks/useFeatureRowSummary";
import { useRowMachine } from "@/hooks/useRowMachine";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { isRemoteRowId } from "@/lib/mesh/remote-row-ids";
import { useFeatureIndicators } from "@/lib/plugin-tabs/indicators";
import { ProviderIcon } from "@/lib/provider-icons";
import type { Attention } from "@/lib/sidebar-attention";
import { rowMetaItems, type RowMetaInput, type RowMetaOptions } from "@/lib/sidebar-row-meta";
import { cn } from "@/lib/utils";
import { useSidebarOption } from "@/stores/sidebar-config-store";
import { RowDetailsHeader } from "./RowDetailsHeader";
import { RowDetailsMessages } from "./RowDetailsMessages";
import { hasRail, RowDetailsRail, type RowDetailsRailProps } from "./RowDetailsRail";
import { RowDetailsRequest } from "./RowDetailsRequest";
import { RowDetailsTodos } from "./RowDetailsTodos";

export interface RowDetailsProps
  extends
    Omit<
      RowMetaInput,
      "summary" | "indicators" | "machine" | "selfMachineName" | "underMachineHeader"
    >,
    Pick<RowDetailsRailProps, "onOpenPort" | "onOpenPr"> {
  attention: Attention;
  /** Its live rename, when it has one. */
  liveTitle: string | undefined;
  titleId?: string;
  className?: string;
}

/** What a row knows of its conversation, for its own body and for these details. */
export type RowFacts = Omit<RowDetailsProps, "titleId" | "className" | "onOpenPort" | "onOpenPr">;

/**
 * Every detail a row can show, whatever its display options leave out; the
 * model reads with the agent. Pull requests have an option of their own here.
 */
const EVERY_DETAIL: Omit<RowMetaOptions, "pr"> = {
  branch: true,
  label: "chip",
  diff: true,
  activity: true,
  ports: true,
  provider: "logo",
  machine: "auto",
  todos: false,
  plugins: true,
};

/**
 * A conversation at a glance, whatever the display options leave out of its
 * row. Everything has one place: its state across the top, what the agent does
 * and says on the left, what surrounds it on the right, the agent at the bottom.
 */
export function RowDetails({
  liveTitle,
  titleId,
  className,
  ...facts
}: RowDetailsProps): ReactElement {
  const { t } = useUiTranslation();
  const { feature, attention } = facts;
  const summary = useFeatureRowSummary(feature.id, attention.state, true);
  const details = useFeatureRowDetails(feature.id, attention.state);
  const machine = useRowMachine(feature);
  // Another machine's plugins run there: this one knows nothing of what they show.
  const indicators = useFeatureIndicators(feature.id, machine === undefined);
  const pr = useSidebarOption("detailsPr");
  const items = rowMetaItems({ ...EVERY_DETAIL, pr }, { ...facts, machine, indicators });
  const rail = hasRail(items);
  const { todos } = summary ?? {};
  // Both are one answer to the user: what they did bring still shows, and why the rest is missing.
  const error =
    summary?.error ??
    (details.error &&
      apiErrorMessage(
        details.error,
        t("sidebar.details.loadFailed", "The details could not be loaded"),
      ));
  return (
    // `data-row-details`: its colors (`sidebar-row-colors.css`), in a popover and in a sheet.
    <div
      data-row-details
      className={cn("@container max-w-full", rail ? "w-[38rem]" : "w-[24rem]", className)}
    >
      <RowDetailsHeader
        feature={feature}
        title={liveTitle ?? feature.title}
        titleId={titleId}
        attention={attention}
        machine={machine}
      />
      {attention.state === "waiting" && <RowDetailsRequest featureId={attention.sourceFeatureId} />}
      <div className={cn(rail && "grid @min-[30rem]:grid-cols-[minmax(0,1fr)_16rem]")}>
        <div className="min-w-0 divide-y divide-border/60">
          {todos && todos.total > 0 && <RowDetailsTodos details={details} progress={todos} />}
          {error && (
            <p role="alert" className="px-3.5 py-3 text-destructive">
              {error}
            </p>
          )}
          <RowDetailsMessages
            summary={summary}
            details={details}
            providerId={feature.runtime_provider}
          />
        </div>
        {rail && <RowDetailsRail {...facts} items={items} />}
      </div>
      <AgentDetails feature={feature} />
    </div>
  );
}

/** Provider, model and effort, then what its processes use, when they run on this machine. */
function AgentDetails({ feature }: { feature: Feature }): ReactElement | null {
  const identity = useAgentIdentity({
    providerId: feature.runtime_provider,
    modelId: feature.model_session,
    thinkingEffort: feature.thinking_effort,
  });
  if (!identity) return null;
  const agent = (
    <p className="flex min-w-0 grow basis-44 items-center gap-2 leading-4 text-muted-foreground">
      <ProviderIcon providerId={feature.runtime_provider} alt="" className="size-4 rounded-sm" />
      <span className="min-w-0 break-words">
        <span className="font-medium text-foreground">{identity.meta.label}</span>
        {` · ${identity.setup}`}
      </span>
    </p>
  );
  return (
    <div className="border-t border-border/60 px-3.5 py-2.5">
      {/* This service measures its own machine only. */}
      {isRemoteRowId(feature.id) ? (
        agent
      ) : (
        <ConversationResources featureId={feature.id} agent={agent} />
      )}
    </div>
  );
}
