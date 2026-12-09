import type { Spec, StateModel } from "@json-render/core";
import { JSONUIProvider, Renderer, useStateStore } from "@json-render/react";
import { memo, useMemo, type ReactElement, type ReactNode } from "react";
import { InfoIcon } from "lucide-react";
import type { ConversationUiActions } from "@/components/generative-ui/ConversationUiActionsContext";
import {
  UiSubmissionStatus,
  UiTerminalConfirmDialog,
} from "@/components/generative-ui/UiActionPanels";
import { UiErrorBoundary } from "@/components/generative-ui/UiErrorBoundary";
import { UnknownUiElement, uiRegistry } from "@/components/generative-ui/registry";
import {
  UiInteractionContext,
  UiNestedCardContext,
} from "@/components/generative-ui/ui-interaction";
import { useUiActionHandlers } from "@/components/generative-ui/useUiActionHandlers";
import { VisualError } from "@/components/visuals/VisualStatus";
import { MAX_RENDERED_ELEMENTS, renderedElementCount } from "@/lib/generative-ui/spec-budget";
import {
  createMemoryStateStore,
  createWidgetStateStore,
  lockingSubmission,
  useWidgetSubmission,
  widgetHash,
} from "@/lib/generative-ui/ui-state-store";
import { isRecord } from "@/lib/generative-ui/json-safety";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";

const EMPTY_STATE: StateModel = {};

interface GenerativeUiWidgetProps {
  spec: Spec;
  /** The fence source: the widget's identity and its error boundary's reset key. */
  code: string;
  issues: readonly string[];
  streaming: boolean;
  actions: ConversationUiActions | null;
  className?: string;
}

/**
 * The spec's initial state by value. A streamed spec re-parses into new
 * objects on every delta; a new seed would mean a new store, which redraws
 * every element of the widget instead of the ones that changed.
 */
function useStableSeed(state: StateModel | undefined): StateModel {
  const json = JSON.stringify(state ?? EMPTY_STATE);
  return useMemo(() => {
    const parsed: unknown = JSON.parse(json);
    return isRecord(parsed) ? parsed : EMPTY_STATE;
  }, [json]);
}

/** What the sanitizer dropped, said once under the widget instead of silently. */
function IssuesNote({ issues }: { issues: readonly string[] }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <p
      role="note"
      title={issues.join("\n")}
      className="mt-2 flex items-start gap-1.5 text-xs text-muted-foreground"
    >
      <InfoIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
      <span className="min-w-0">
        {t("conversation.stream.generativeUi.issues", {
          count: issues.length,
          first: issues[0],
          defaultValue_one: "Part of this UI was ignored: {{first}}",
          defaultValue_other: "{{count}} parts of this UI were ignored, first: {{first}}",
        })}
      </span>
    </p>
  );
}

/**
 * Draws the widget only while its repeats expand to at most
 * `MAX_RENDERED_ELEMENTS` instances over its current state, checked again on
 * every state change (adding rows grows it); past that, says why. It reads
 * the provider's state, so it adds no subscription of its own.
 */
function RenderBudget({ spec, children }: { spec: Spec; children: ReactNode }): ReactNode {
  const { t } = useUiTranslation();
  const { state } = useStateStore();
  const fits = useMemo(
    () => renderedElementCount(spec, state) <= MAX_RENDERED_ELEMENTS,
    [spec, state],
  );
  if (fits) return children;
  return (
    <VisualError
      message={t(
        "conversation.stream.generativeUi.tooManyElements",
        "This UI would draw more than {{limit}} elements, so it is not shown.",
        { limit: MAX_RENDERED_ELEMENTS },
      )}
    />
  );
}

/**
 * A parsed `cadencr-ui` spec drawn with CadencR's own components. A settled
 * widget keeps its state in `useGenerativeUiStore` (so scrolling it away and
 * back shows the same answers). Its submit button sends that state to the
 * agent; from then on the widget is locked on the values it sent, which the
 * transcript keeps. A streaming widget is a read-only preview.
 */
export const GenerativeUiWidget = memo(function GenerativeUiWidget({
  spec,
  code,
  issues,
  streaming,
  actions,
  className,
}: GenerativeUiWidgetProps): ReactElement {
  const hash = useMemo(() => (streaming ? null : widgetHash(code)), [code, streaming]);
  const scope = actions?.scope ?? null;
  const submission = useWidgetSubmission(scope, hash);
  const initialState = useStableSeed(spec.state);
  const store = useMemo(
    () =>
      hash === null
        ? createMemoryStateStore(initialState)
        : createWidgetStateStore(scope, hash, initialState),
    [hash, initialState, scope],
  );
  const ui = useUiActionHandlers({
    widgetHash: hash,
    mode: streaming ? "streaming" : lockingSubmission(submission) ? "locked" : "live",
    submission,
    actions,
    store,
  });
  const isRootCard = spec.elements[spec.root]?.type === "Card";
  const rendered = (
    <Renderer spec={spec} registry={uiRegistry} loading={streaming} fallback={UnknownUiElement} />
  );
  return (
    <div className={cn("@container flex min-w-0 flex-col", className)} data-cadencr-ui={ui.mode}>
      <UiInteractionContext.Provider value={ui.mode}>
        <UiErrorBoundary resetKey={code}>
          <JSONUIProvider registry={uiRegistry} store={store} handlers={ui.handlers}>
            <RenderBudget spec={spec}>
              {isRootCard ? (
                <UiNestedCardContext.Provider value={false}>
                  {rendered}
                </UiNestedCardContext.Provider>
              ) : (
                rendered
              )}
            </RenderBudget>
          </JSONUIProvider>
        </UiErrorBoundary>
      </UiInteractionContext.Provider>
      {!streaming && issues.length > 0 && <IssuesNote issues={issues} />}
      <UiSubmissionStatus sending={ui.sending} submission={submission} error={ui.submitError} />
      {ui.command !== null && (
        <UiTerminalConfirmDialog
          command={ui.command}
          onConfirm={ui.confirmCommand}
          onCancel={ui.cancelCommand}
        />
      )}
    </div>
  );
});
