import { useUiTranslation } from "@/lib/i18n/ui";
import { memo, useCallback, type ReactElement } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useShallow } from "zustand/react/shallow";
import { useGetFeature } from "@/api/generated";
import { navigateToFeatureIdOrHome } from "@/components/project-feature-navigation";
import { SessionGateCard } from "@/components/SessionGateCard";
import type { SessionGateEnvelope } from "@/lib/session-gate";
import { useSessionStatusStore } from "@/stores/session-status-store";

interface SessionGateBlockProps {
  gate: SessionGateEnvelope;
}

interface GatePresentationProps extends SessionGateBlockProps {
  title: string;
  projectId?: number;
  lookupError?: boolean;
}

export const SessionGateBlock = memo(function SessionGateBlock({
  gate,
}: SessionGateBlockProps): ReactElement {
  if (gate.childFeatureTitle && gate.childProjectId !== undefined) {
    return (
      <GatePresentation
        gate={gate}
        title={gate.childFeatureTitle}
        projectId={gate.childProjectId}
      />
    );
  }
  return <SessionGateLookup gate={gate} />;
});

const SessionGateLookup = memo(function SessionGateLookup({
  gate,
}: SessionGateBlockProps): ReactElement {
  const featureQuery = useGetFeature(gate.childFeatureId);
  const { t } = useUiTranslation();
  const title =
    featureQuery.data?.title ??
    gate.childFeatureTitle ??
    (featureQuery.isLoading
      ? t("conversation.composer.sessionGateBlock.loading", "Loading conversation…")
      : t("conversation.composer.sessionGateBlock.session", "Session {{id}}", {
          id: gate.childSessionId,
        }));
  return (
    <GatePresentation
      gate={gate}
      title={title}
      projectId={featureQuery.data?.project_id ?? gate.childProjectId}
      lookupError={featureQuery.isError}
    />
  );
});

const GatePresentation = memo(function GatePresentation({
  gate,
  title,
  projectId,
  lookupError = false,
}: GatePresentationProps): ReactElement {
  const { t } = useUiTranslation();
  const navigate = useNavigate();
  const [childStatus, hasStatusSnapshot] = useSessionStatusStore(
    useShallow((state) => [state.bySession[gate.childSessionId], state.hasSnapshot] as const),
  );
  const isPending =
    childStatus === undefined
      ? !hasStatusSnapshot
      : childStatus.status === "question" &&
        (childStatus.requestId === null ||
          childStatus.requestId === undefined ||
          childStatus.requestId === gate.requestId);
  const openChild = useCallback((): void => {
    if (projectId !== undefined)
      navigateToFeatureIdOrHome(navigate, projectId, gate.childFeatureId);
  }, [gate.childFeatureId, navigate, projectId]);
  return (
    <SessionGateCard
      gate={gate}
      state={isPending ? "pending" : "resolved"}
      link={{
        onOpen: openChild,
        disabled: projectId === undefined,
        title: lookupError
          ? t(
              "conversation.composer.sessionGateBlock.childConversationCouldNotBeLoaded",
              "Child conversation could not be loaded",
            )
          : t(
              "conversation.composer.sessionGateBlock.openChildConversation",
              "Open child conversation",
            ),
        label: (
          <span className="max-w-64 truncate">
            {lookupError
              ? t(
                  "conversation.composer.sessionGateBlock.titleUnavailable",
                  "{{title}} (title unavailable)",
                  { title },
                )
              : title}
          </span>
        ),
      }}
    />
  );
});
