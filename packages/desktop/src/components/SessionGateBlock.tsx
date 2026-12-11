import { useUiTranslation } from "@/lib/i18n/ui";
import { memo, type ReactElement } from "react";
import { SessionGateCard } from "@/components/SessionGateCard";
import {
  useOpenScopedFeature,
  useScopedFeature,
  useScopedSessionStatus,
} from "@/hooks/useScopedFeature";
import type { SessionGateEnvelope } from "@/lib/session-gate";

interface SessionGateBlockProps {
  gate: SessionGateEnvelope;
}

interface GatePresentationProps extends SessionGateBlockProps {
  title: string;
  /** Opens the child conversation; null when it can't be. */
  openChild: (() => void) | null;
  lookupError?: boolean;
}

export const SessionGateBlock = memo(function SessionGateBlock({
  gate,
}: SessionGateBlockProps): ReactElement {
  if (gate.childFeatureTitle && gate.childProjectId !== undefined) {
    return <KnownChildGate gate={gate} title={gate.childFeatureTitle} />;
  }
  return <SessionGateLookup gate={gate} />;
});

/** The envelope names the child already: only opening it is resolved. */
function KnownChildGate({ gate, title }: SessionGateBlockProps & { title: string }): ReactElement {
  const openChild = useOpenScopedFeature(gate.childFeatureId, gate.childProjectId);
  return <GatePresentation gate={gate} title={title} openChild={openChild} />;
}

const SessionGateLookup = memo(function SessionGateLookup({
  gate,
}: SessionGateBlockProps): ReactElement {
  const featureQuery = useScopedFeature(gate.childFeatureId, {
    fallbackProjectId: gate.childProjectId,
  });
  const { t } = useUiTranslation();
  const title =
    featureQuery.feature?.title ??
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
      openChild={featureQuery.open}
      lookupError={featureQuery.isError}
    />
  );
});

const GatePresentation = memo(function GatePresentation({
  gate,
  title,
  openChild,
  lookupError = false,
}: GatePresentationProps): ReactElement {
  const { t } = useUiTranslation();
  const [childStatus, hasStatusSnapshot] = useScopedSessionStatus(gate.childSessionId);
  const isPending =
    childStatus === undefined
      ? !hasStatusSnapshot
      : childStatus.status === "question" &&
        (childStatus.requestId === null ||
          childStatus.requestId === undefined ||
          childStatus.requestId === gate.requestId);
  return (
    <SessionGateCard
      gate={gate}
      state={isPending ? "pending" : "resolved"}
      link={{
        onOpen: openChild,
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
