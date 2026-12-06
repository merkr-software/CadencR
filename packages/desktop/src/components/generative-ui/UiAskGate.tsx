import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, memo, Suspense, useMemo, type ReactElement } from "react";
import { Loader2Icon, MessageCircleQuestionIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  useConversationUiActions,
  type ConversationUiActions,
} from "@/components/generative-ui/ConversationUiActionsContext";
import { VisualError, VisualLoading } from "@/components/visuals/VisualStatus";
import { apiErrorMessage } from "@/lib/api-errors";
import {
  answerFeatureUiAsk,
  getListFeatureUiAsksQueryKey,
  listFeatureUiAsks,
  type UiAskAnswerRequest,
  type UiAskDto,
} from "@/api/generated";
import { invalidateUiAsks } from "@/lib/generative-ui/ui-ask-invalidation";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useFeaturePendingRequestId } from "@/stores/pending-gate-popover-selectors";
import { useFeatureStatus } from "@/stores/session-status-selectors";

const GenerativeUiFence = lazy(() => import("@/components/generative-ui/GenerativeUiFence"));

/**
 * One `project_ask_ui` request: the agent's widget, waiting in this turn
 * for the user. Its submit sends the widget's state (and the button
 * pressed) back as the tool's result instead of a message; Dismiss answers
 * "cancelled". The card leaves once the service confirms (the session's
 * gate status changes); until then the widget stays locked on "Sending…".
 */
function UiAskCard({ ask, featureId }: { ask: UiAskDto; featureId: number }): ReactElement {
  const { t } = useUiTranslation();
  const conversation = useConversationUiActions();
  const queryClient = useQueryClient();
  const answer = useMutation({
    mutationFn: (body: UiAskAnswerRequest) => answerFeatureUiAsk(featureId, ask.request_id, body),
    // Read the list again, whatever came back: answering one of two asks
    // leaves the session's gate on the other, and an ask already answered
    // elsewhere (`UI_ASK_NOT_FOUND`) drops its card. `app.ui_asks_changed`
    // tells the other devices.
    onSettled: () => invalidateUiAsks(queryClient, featureId),
  });
  const { mutateAsync } = answer;
  const actions = useMemo<ConversationUiActions | null>(
    () =>
      conversation && {
        ...conversation,
        scope: `ui-ask:${ask.request_id}`,
        // The waiting call returns the answer: no message in the transcript.
        submitForm: async ({ button, state }) => {
          await mutateAsync({ outcome: "submitted", button, values: state });
        },
      },
    [ask.request_id, conversation, mutateAsync],
  );
  const code = useMemo(() => JSON.stringify(ask.spec, null, 2), [ask.spec]);
  const dismissing = answer.isPending && answer.variables?.outcome === "cancelled";
  return (
    <section
      aria-label={t("conversation.stream.generativeUi.askRegion", "Question from the agent")}
      className="mx-auto mb-2 flex max-h-[50vh] w-full max-w-3xl flex-col gap-2 overflow-y-auto rounded-lg border border-border bg-background p-3 shadow-sm"
    >
      <header className="flex items-center gap-2 text-sm">
        <MessageCircleQuestionIcon className="size-4 shrink-0 text-[var(--acc-cyan)]" aria-hidden />
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
          {ask.title ??
            t(
              "conversation.stream.generativeUi.askDefaultTitle",
              "The agent is waiting for your answer",
            )}
        </span>
        <Button
          size="xs"
          variant="ghost"
          disabled={answer.isPending}
          onClick={() => answer.mutate({ outcome: "cancelled" })}
        >
          {dismissing && <Loader2Icon className="animate-spin" />}
          {t("conversation.stream.generativeUi.askDismiss", "Dismiss")}
        </Button>
      </header>
      <Suspense
        fallback={
          <VisualLoading
            label={t("conversation.stream.visual.loadingInteractiveUi", "Loading interactive UI…")}
          />
        }
      >
        <GenerativeUiFence code={code} variant="bare" actions={actions} />
      </Suspense>
      {answer.isError && answer.variables?.outcome === "cancelled" && (
        <VisualError
          message={apiErrorMessage(answer.error, t("common.unknownError", "Unknown error"))}
        />
      )}
    </section>
  );
}

/**
 * The agent's pending `project_ask_ui` requests for this conversation, above
 * its composer. They are read again whenever the session's gate changes
 * (the service raises a question gate per request) and on every
 * `app.ui_asks_changed`, so the list follows the service without any local
 * bookkeeping.
 */
export const UiAskGate = memo(function UiAskGate({
  featureId,
}: {
  featureId: number | undefined;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const { status, kind } = useFeatureStatus(featureId);
  const requestId = useFeaturePendingRequestId(featureId ?? 0);
  // An ask raises a question gate; permissions and plans never hold one.
  const awaitsQuestion = featureId !== undefined && status === "question" && kind === "question";
  const asks = useQuery({
    // Keyed by the live gate: each new or resolved ask reads the list again.
    queryKey: [...getListFeatureUiAsksQueryKey(featureId ?? 0), requestId ?? ""],
    queryFn: ({ signal }) => listFeatureUiAsks(featureId ?? 0, signal),
    enabled: awaitsQuestion,
    refetchOnWindowFocus: false,
    gcTime: 30_000,
  });
  if (featureId === undefined || !awaitsQuestion) return null;
  if (asks.isError) {
    return (
      <VisualError
        message={t(
          "conversation.stream.generativeUi.askLoadFailed",
          "Could not load the agent's question: {{error}}",
          { error: apiErrorMessage(asks.error, t("common.unknownError", "Unknown error")) },
        )}
      />
    );
  }
  if (!asks.data || asks.data.length === 0) return null;
  return (
    <>
      {asks.data.map((ask) => (
        <UiAskCard key={ask.request_id} ask={ask} featureId={featureId} />
      ))}
    </>
  );
});
