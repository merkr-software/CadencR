import type { ReactElement } from "react";
import type { FeaturePendingGateResponse } from "@/api/generated";
import {
  effectiveGateKind,
  gateQuestions,
  permissionContext,
  sidebarGatePrompt,
} from "@/components/sidebar-pending-gate";
import { PermissionCommand } from "@/components/sidebar-gate/PermissionGateBody";
import { useWaitingActionView } from "@/components/SidebarNextActionLine";
import { Skeleton } from "@/components/ui/skeleton";
import { useFeaturePendingGate } from "@/hooks/useFeaturePendingGate";
import { DetailsSection } from "./DetailsSection";

/**
 * What a waiting conversation asks for, as its quick reply words it: read in
 * full here, answered there. `featureId`: the conversation that asks.
 */
export function RowDetailsRequest({ featureId }: { featureId: number }): ReactElement | null {
  const { gate, isLoading, errorMessage } = useFeaturePendingGate({ featureId, enabled: true });
  const { detail } = useWaitingActionView(featureId);
  // Asked through an interactive UI, which only the conversation shows.
  if (!gate && !isLoading && !errorMessage) return null;
  return (
    <div data-row-details-request className="border-b border-border/60">
      <DetailsSection title={detail}>
        {gate ? (
          <Request gate={gate} />
        ) : isLoading ? (
          <Skeleton className="h-7 w-full" />
        ) : (
          <p className="text-destructive">{errorMessage}</p>
        )}
      </DetailsSection>
    </div>
  );
}

function Request({ gate }: { gate: FeaturePendingGateResponse }): ReactElement {
  const kind = effectiveGateKind(gate);
  if (kind === "permission") {
    const context = permissionContext(gate);
    return (
      <>
        {context.justification && (
          <p className="line-clamp-3 leading-5 break-words whitespace-pre-line text-foreground/90">
            {context.justification}
          </p>
        )}
        <PermissionCommand context={context} />
      </>
    );
  }
  const lines =
    kind === "question"
      ? gateQuestions(gate).map(({ question }) => question)
      : [sidebarGatePrompt(gate)];
  return (
    <>
      {lines.map((line, index) => (
        <p
          key={index}
          className="line-clamp-6 text-[13px] leading-5 font-medium break-words whitespace-pre-line text-foreground"
        >
          {line}
        </p>
      ))}
    </>
  );
}
