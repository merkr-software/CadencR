import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { forwardRef, memo, useId, useMemo, type ReactNode } from "react";
import { useProvisional } from "@/hooks/useProvisionalConversation";
import { useSessionCommandPending } from "@/hooks/useSessionCommandPending";
import { cn } from "@/lib/utils";
import { useShortcutLabel } from "@/hooks/useShortcutLabel";
import { useShowsKeyboardHints } from "@/hooks/useShowsKeyboardHints";
import { formatKey } from "@/lib/shortcuts/format";
import { withSideQuestionSkill } from "@/lib/side-question-skill";
import { supportsDollarSkillReferences } from "@/lib/prompt-command-policy";
import { guideAnchor } from "@/lib/guides/guide-anchor";
import type { AgentPromptBarHandle, AgentPromptBarProps } from "./agent-prompt-bar-types";
import { AgentGateStack, AgentPromptStack } from "./AgentPromptStack";
import { AgentQuestionDrawer } from "./AgentQuestionDrawer";
import { PlanApprovalBar } from "./PlanApprovalBar";
import { PromptBarActions } from "./PromptBarActions";
import { useQueueTargetName } from "./launch-machine/useQueueTargetName";
import { PromptEditor } from "./prompt-editor/PromptEditor";
import { ShellCommandModeMarker } from "./ShellCommandModeMarker";
import { SplitSendActions } from "./SplitSendActions";
import { ToolPermissionPrompt } from "./ToolPermissionPrompt";
import { AssistMenu } from "./composer/AssistMenu";
import { ComposerGuideMoments } from "./composer/ComposerGuideMoments";
import { QueuedSettingsHint } from "./composer/QueuedSettingsHint";
import { CompactionHint } from "./composer/CompactionHint";
import { ComposerContextProvider, ComposerDraftProvider } from "./composer/ComposerContext";
import { ContextMeter } from "./composer/ContextMeter";
import { ContextTray } from "./composer/ContextTray";
import { HistoryButton } from "./composer/HistoryButton";
import { RunningSweep } from "./composer/RunningSweep";
import { PromptSuggestionButton, PromptSuggestionStatus } from "./composer/PromptSuggestion";
import { usePromptSuggestion } from "./composer/usePromptSuggestion";
import { StopArmHint } from "./composer/StopArmHint";
import { useComposerContextValue } from "./composer/useComposerContextValue";
import { InstrumentPlacementContext } from "./composer/InstrumentPlacement";
import { InstrumentRow } from "./composer/InstrumentRow";
import { useInstrumentRows, type PlaceInstrument } from "./composer/useInstrumentRows";
import {
  useAgentPromptBarController,
  type AgentPromptBarController,
} from "./useAgentPromptBarController";

export type { AgentPromptBarHandle, SplitSendAction } from "./agent-prompt-bar-types";

const AgentPromptBarImpl = forwardRef<AgentPromptBarHandle, AgentPromptBarProps>(
  function AgentPromptBar(props, ref) {
    const controller = useAgentPromptBarController(props, ref);
    const composerContext = useComposerContextValue(props, controller);
    return (
      <ComposerContextProvider value={composerContext}>
        <SpecialPrompt props={props} controller={controller} />
        <PromptComposer props={props} controller={controller} />
      </ComposerContextProvider>
    );
  },
);

/** Memoized: it sits beside the agent stream, whose every delta re-renders its parents. */
export const AgentPromptBar = memo(AgentPromptBarImpl);

function SpecialPrompt({
  props,
  controller,
}: {
  props: AgentPromptBarProps;
  controller: AgentPromptBarController;
}) {
  const special = controller.special;
  const content =
    special.visiblePermission && props.onPermissionDecision ? (
      <ToolPermissionPrompt
        key={
          special.visiblePermission.requestId ??
          `${special.visiblePermission.toolName}:${special.visiblePermission.pattern}`
        }
        permission={special.visiblePermission}
        onDecision={props.onPermissionDecision}
        onCancel={props.onGateClose}
        onLater={special.putPermissionOff}
        disableShortcuts={props.disableShortcuts}
        isSubmitting={!!props.isSubmittingPermission}
      />
    ) : special.visiblePlanApproval && props.onPlanApprove && props.onPlanRequestChanges ? (
      <PlanApprovalBar
        allowedPrompts={special.visiblePlanApproval.allowedPrompts}
        initialFeedback={controller.state.text}
        approveLabel={props.planApproveLabel}
        onApprove={props.onPlanApprove}
        onRequestChanges={props.onPlanRequestChanges}
        onReject={props.onGateClose ?? props.onPlanReject}
        error={props.planApprovalError}
        isSubmitting={!!props.isSubmittingPermission}
      />
    ) : special.visibleQuestions?.length && props.onQuestionResponse ? (
      <AgentQuestionDrawer
        key={`${props.sessionId}:${props.pendingQuestionRequestId}`}
        draftIdentity={
          props.sessionId != null && props.pendingQuestionRequestId
            ? {
                sessionId: props.sessionId,
                requestId: props.pendingQuestionRequestId,
              }
            : undefined
        }
        isSubmitting={props.isSubmittingPermission}
        questions={special.visibleQuestions}
        open
        onSubmit={props.onQuestionResponse}
        onCancel={props.onGateClose}
        onLater={special.putQuestionOff}
        inline
        disableShortcuts={props.disableShortcuts}
      />
    ) : null;
  return content ? (
    <>
      <AgentGateStack schedules={props.schedules} />
      <div data-permission-area={!!special.visiblePermission} data-question-area>
        {content}
      </div>
    </>
  ) : null;
}

function PromptComposer({
  props,
  controller,
}: {
  props: AgentPromptBarProps;
  controller: AgentPromptBarController;
}) {
  const { state } = controller;
  return (
    <ComposerDraftProvider value={state.text}>
      <div
        ref={state.wrapperRef}
        data-agent-prompt-bar="true"
        hidden={controller.special.hasSpecialState}
        aria-hidden={controller.special.hasSpecialState}
        className={cn(
          // On a phone the card reaches closer to the sides (8px) than to the
          // tab bar or the keyboard (12px): the screen's dark bezel and round
          // corners add to the side gap to the eye, the tab bar's rule does
          // not, so equal measures read as a card sitting too low.
          "flex min-h-0 flex-col px-3 pb-4 phone:px-2 phone:pb-3",
          props.noTopPadding ? "pt-0" : "pt-3",
          "group-data-[agent-dragover]/agent-section:ring-2 group-data-[agent-dragover]/agent-section:ring-inset group-data-[agent-dragover]/agent-section:ring-primary/50",
        )}
        {...state.attachments.dragHandlers}
      >
        <AgentPromptStack props={props} controller={controller} />
        <PromptSurface props={props} controller={controller} />
        {props.splitSendActions && !controller.isRunning && !controller.isShellCommandMode && (
          <SplitSendActions
            actions={props.splitSendActions}
            disabled={!controller.sending.canSend}
            onAction={controller.sending.handleSplitAction}
          />
        )}
      </div>
    </ComposerDraftProvider>
  );
}

/**
 * The composer card: launch manifest (first prompt), session header (only
 * when one instrument row runs out of room), context tray, the editor, then
 * the instrument row (`useInstrumentRows`).
 */
function PromptSurface({
  props,
  controller,
}: {
  props: AgentPromptBarProps;
  controller: AgentPromptBarController;
}) {
  const { t } = useUiTranslation();
  const queueCombo = useShortcutLabel("agent-send");
  const citesKeys = useShowsKeyboardHints();
  const { editorActions, sending, state } = controller;
  const rows = useInstrumentRows();
  const suggestion = usePromptSuggestion(props, controller);
  const suggestionId = useId();
  const slashCommands = useMemo(() => {
    const commands = withSideQuestionSkill(props.slashCommandsOverride, props.sessionId, t);
    const { canSuggest } = sending;
    return canSuggest ? commands?.filter(({ name }) => canSuggest(name)) : commands;
  }, [props.slashCommandsOverride, props.sessionId, sending.canSuggest, t]);
  // The 40% cap keeps a long draft from swallowing the transcript, but it
  // counts this card's own chrome (manifest, chips, instrument row, ~170px on a
  // first prompt). With the phone keyboard up, 40% of the visible height is
  // less than that, so the editor got 0px and typed text was invisible. The
  // rem floor keeps a few lines for the editor (in desktop windows under 640px
  // tall too, which had the same squeeze); with the phone keyboard up the card
  // takes what the header leaves and the draft stops at six lines instead
  // (`composer.css`). The composer's `min-h-0` chain still shrinks it to fit
  // the frame.
  return (
    <div
      data-composer-card
      {...guideAnchor("composer.prompt")}
      data-shell-command-mode={controller.isShellCommandMode || undefined}
      data-running={controller.isRunning || undefined}
      data-instrument-rows={rows.split ? 2 : 1}
      className="glass-surface flex max-h-(--composer-max-height) min-h-0 flex-col rounded-lg border border-transparent bg-muted/40 transition-colors focus-within:bg-muted/55"
      onClick={editorActions.handleSurfaceClick}
    >
      {controller.isRunning && <RunningSweep />}
      <ComposerGuideMoments
        isFirstPrompt={props.isFirstPrompt === true}
        isRunning={controller.isRunning}
        canSteer={!sending.queuesOnEnter}
        hasFullSyntax={
          props.localReferences !== false &&
          !supportsDollarSkillReferences(controller.promptCommandPolicy)
        }
        commands={slashCommands}
      />
      <FirstPromptManifest props={props} controller={controller} />
      <InstrumentRow
        top
        hidden={!rows.split}
        start={rows.zones.topLeft}
        end={rows.zones.topRight}
      />
      <ContextTray />
      <div
        data-composer-draft
        className={cn(
          "flex min-h-0 flex-1 items-start gap-1.5 px-4 pb-2",
          rows.split ? "pt-2" : "pt-3.5",
        )}
      >
        {controller.isShellCommandMode && (
          <ShellCommandModeMarker onClear={editorActions.clearShellCommandMode} />
        )}
        <PromptEditor
          ref={state.editorRef}
          onChange={editorActions.handleEditorChange}
          onEnterSend={sending.handleEnterSend}
          onModEnterSend={sending.handleModEnterSend}
          onArrowUp={editorActions.handleArrowUp}
          onArrowDown={editorActions.handleArrowDown}
          isBrowsingHistory={editorActions.isBrowsingHistory}
          placeholder={
            suggestion?.text ?? promptPlaceholder(props, controller, { citesKeys, queueCombo }, t)
          }
          onAcceptSuggestion={suggestion?.accept}
          describedBy={suggestion ? suggestionId : undefined}
          className="min-h-0 flex-1 resize-none overflow-y-auto border-0 bg-transparent px-0 py-0 text-sm leading-(--composer-line) shadow-none focus:border-0 focus:ring-0"
          localReferences={props.localReferences}
          mentionProjectId={props.projectId}
          mentionFeatureId={props.featureId}
          slashCommands={slashCommands}
          slashCommandsLoading={props.slashCommandsLoading}
          slashCommandsError={props.slashCommandsError}
          promptCommandPolicy={controller.promptCommandPolicy}
          onPasteImages={state.attachments.addFiles}
          onPasteLongText={editorActions.handlePasteLongText}
        />
        <PromptSuggestionButton suggestion={suggestion} />
        <PromptSuggestionStatus
          id={suggestionId}
          suggestion={suggestion}
          announces={!props.disableShortcuts && props.agentTabActive !== false}
        />
      </div>
      <InstrumentRow
        rowRef={rows.rowRef}
        start={rows.zones.bottomLeft}
        end={rows.zones.bottomRight}
      />
      <ComposerInstruments props={props} controller={controller} place={rows.place} />
    </div>
  );
}

/**
 * Where and how the first prompt starts. A skill that needs Git hides it in a
 * project without one, unless the project can still change: another may have it.
 */
function FirstPromptManifest({
  props,
  controller,
}: {
  props: AgentPromptBarProps;
  controller: AgentPromptBarController;
}): ReactNode {
  const provisional = useProvisional() !== null;
  const needsGit = controller.sending.skillWizard.status === "requires-git";
  return props.isFirstPrompt && (provisional || !needsGit) ? props.launchManifest : null;
}

/**
 * Every instrument of the card, each claiming its slot in the instrument rows.
 * The session embedder's controls (`instrumentLeading`) claim theirs through
 * `InstrumentPlacementContext`.
 */
function ComposerInstruments({
  props,
  controller,
  place,
}: {
  props: AgentPromptBarProps;
  controller: AgentPromptBarController;
  place: PlaceInstrument;
}) {
  const { sending, state } = controller;
  const stopping = useSessionCommandPending(props.wsSessionId, "interrupt");
  const queueFor = useQueueTargetName(props.featureId);
  return (
    <>
      {place("autoscroll", props.instrumentStart)}
      <InstrumentPlacementContext.Provider value={place}>
        {props.instrumentLeading}
      </InstrumentPlacementContext.Provider>
      {place("queued-settings", <QueuedSettingsHint wsSessionId={props.wsSessionId} />)}
      {place("compaction", <CompactionHint />)}
      {place("meter", <ContextMeter />)}
      {place("todos", props.instrumentTrailing)}
      {place("history", <HistoryButton />)}
      {place("assist", <AssistMenu />)}
      {place("stop-arm", <StopArmHint />)}
      {place(
        "actions",
        <PromptBarActions
          onAddFiles={state.attachments.addFiles}
          providerId={props.providerId}
          inputsDisabled={!!props.disabled || sending.sending || controller.isShellCommandMode}
          isRunning={controller.isRunning}
          onStop={props.onStop}
          stopping={stopping}
          onSend={sending.handleSend}
          canSend={sending.canSend}
          sending={sending.sending}
          showSendButton={controller.isShellCommandMode || !props.splitSendActions}
          schedule={controller.isShellCommandMode ? undefined : sending.scheduleControl}
          onQueue={sending.canQueue ? sending.handleQueue : undefined}
          queuesOnEnter={sending.queuesOnEnter}
          queueFor={queueFor}
        />,
      )}
    </>
  );
}

/** What the placeholder may cite: no keys under a finger (`useShowsKeyboardHints`). */
interface PlaceholderKeys {
  citesKeys: boolean;
  queueCombo: string;
}

/**
 * The placeholder states what Enter will do right now. The phone layout gets
 * short variants; elsewhere a touch pointer drops the keys but keeps the typed
 * triggers (@, @@, /, !), which any keyboard types (as `ComposerHelp` does).
 */
function promptPlaceholder(
  props: AgentPromptBarProps,
  controller: AgentPromptBarController,
  { citesKeys, queueCombo }: PlaceholderKeys,
  t: UiTranslator,
) {
  if (controller.sending.sending)
    return t("conversation.composer.agentPromptBar.sending", "Sending…");
  if (controller.state.isMobile) {
    if (props.status === "question")
      return t("conversation.composer.agentPromptBar.answer", "Answer to resume…");
    if (controller.isRunning)
      return controller.sending.queuesOnEnter
        ? t("conversation.composer.agentPromptBar.queue", "Queue a message…")
        : t("conversation.composer.agentPromptBar.steer", "Steer the agent…");
    return props.isFirstPrompt
      ? t("conversation.composer.agentPromptBar.describe", "Describe the task…")
      : t("conversation.composer.agentPromptBar.message", "Message the agent…");
  }
  if (props.status === "question")
    return t("conversation.composer.agentPromptBar.answerToResume", "Answer to resume the agent…");
  // Plain Enter is wired in the prompt editor, not the registry: format the
  // token so Linux reads "Enter" where macOS draws the return glyph.
  const enter = formatKey("enter");
  if (controller.sending.queuesOnEnter)
    return citesKeys
      ? t(
          "conversation.composer.agentPromptBar.queueHint",
          "{{enter}} to queue your message until the agent finishes",
          { enter },
        )
      : t("conversation.composer.agentPromptBar.queue", "Queue a message…");
  if (controller.isRunning)
    return citesKeys
      ? t(
          "conversation.composer.agentPromptBar.steerHint",
          "{{enter}} to steer the agent at its next step, {{queueCombo}} to queue it after this turn",
          { enter, queueCombo },
        )
      : t("conversation.composer.agentPromptBar.steer", "Steer the agent…");
  if (props.isFirstPrompt)
    return t(
      "conversation.composer.agentPromptBar.describeWithSyntax",
      "Describe the task — @ for files, / for commands",
    );
  if (props.localReferences === false)
    return t(
      "conversation.composer.agentPromptBar.messageWithCommands",
      "Message the agent — {{commands}}",
      { commands: controller.promptCommandHint },
    );
  return t(
    "conversation.composer.agentPromptBar.messageWithSyntax",
    "Message the agent — @ files, @@ conversations, {{commands}}",
    { commands: controller.promptCommandHint },
  );
}
