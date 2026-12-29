import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { CornerDownRight, ListPlus, Loader2, Send, Square } from "lucide-react";
import { cn } from "@/lib/utils";
import { ImageAttachmentButton } from "./ImageAttachmentButton";
import { AutoMessageMenu } from "./AutoMessageMenu";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import { guideAnchor } from "@/lib/guides/guide-anchor";
import { ShortcutTooltip } from "./ShortcutTooltip";

export interface PromptBarScheduleControl {
  /** Opens the conversation's schedule editor with the composer's text. */
  requestSchedule: () => void;
  disabled: boolean;
}

interface PromptBarActionsProps {
  onAddFiles: (files: FileList | File[]) => void;
  providerId?: string;
  /** `disabled || sending` — gates the attachment picker. */
  inputsDisabled: boolean;
  isRunning: boolean;
  onStop: () => void;
  /** A Stop was sent and the backend has not answered yet. */
  stopping?: boolean;
  onSend: () => void;
  canSend: boolean;
  sending: boolean;
  /** False when split send actions render their own buttons below the input. */
  showSendButton: boolean;
  schedule?: PromptBarScheduleControl;
  /** Queue the draft for after the turn; present only while the agent works. */
  onQueue?: () => void;
  /** The provider can't take mid-turn prompts: the main button queues. */
  queuesOnEnter?: boolean;
  /** The first prompt waits for this offline machine: Send reads "Queue for <machine>". */
  queueFor?: string | null;
}

const PRIMARY =
  "flex h-(--composer-instrument-size) shrink-0 items-center justify-center gap-1.5 bg-primary text-primary-foreground transition-[background-color,opacity] hover:bg-primary/90 disabled:opacity-30";

/**
 * Trailing run controls of the composer's instrument row.
 *
 * Idle: Send, with a chevron for scheduling. While the agent works the same
 * button becomes **Steer** (the draft reaches the running turn at its next
 * step), the chevron adds "Queue after this turn", and a labelled **Stop**
 * sits beside it — a square, never the pause glyph, because stopping ends the
 * turn rather than suspending it.
 */
export function PromptBarActions({
  onAddFiles,
  providerId,
  inputsDisabled,
  isRunning,
  onStop,
  stopping = false,
  onSend,
  canSend,
  sending,
  showSendButton,
  schedule,
  onQueue,
  queuesOnEnter = false,
  queueFor = null,
}: PromptBarActionsProps) {
  const showMenu = !!schedule || !!onQueue;
  const showActionGroup = showSendButton || showMenu;

  return (
    <div className="flex shrink-0 items-center gap-1.5 self-end phone:gap-2.5">
      <ImageAttachmentButton
        onFilesSelected={onAddFiles}
        disabled={inputsDisabled}
        providerId={providerId}
      />
      {isRunning && <StopAction onStop={onStop} stopping={stopping} />}
      {showActionGroup && (
        <div {...guideAnchor("composer.send")} className="inline-flex items-center">
          {showSendButton && (
            <SendAction
              onSend={onSend}
              onQueue={onQueue}
              canSend={canSend}
              sending={sending}
              isRunning={isRunning}
              queuesOnEnter={queuesOnEnter}
              queueFor={queueFor}
              joinsMenu={showMenu}
            />
          )}
          {showMenu && (
            <AutoMessageMenu
              requestSchedule={schedule?.requestSchedule}
              scheduleDisabled={schedule?.disabled ?? true}
              onQueue={onQueue}
              disabled={(!schedule || schedule.disabled) && !onQueue}
              className={cn(
                "w-5 bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground data-[state=open]:bg-primary/90 data-[state=open]:text-primary-foreground",
                showSendButton
                  ? "rounded-l-none rounded-r-md border-l border-primary-foreground/20"
                  : "rounded-md",
              )}
            />
          )}
        </div>
      )}
    </div>
  );
}

/** Enter runs the main button's action in the prompt, whatever it is right now. */
const SEND_KEYS = ["enter"];

type SendActionProps = Pick<
  PromptBarActionsProps,
  "onSend" | "onQueue" | "canSend" | "sending" | "isRunning"
> & {
  queuesOnEnter: boolean;
  queueFor: string | null;
  /** The schedule/queue menu sits right after it: the two read as one control. */
  joinsMenu: boolean;
};

/** Send, Steer, Queue (a provider that takes no mid-turn prompt) or "Queue for <machine>". */
function SendAction({
  onSend,
  onQueue,
  canSend,
  sending,
  isRunning,
  queuesOnEnter,
  queueFor,
  joinsMenu,
}: SendActionProps) {
  const { t } = useUiTranslation();
  const queued = !isRunning && queueFor !== null;
  const label = queued ? queueLabel(t, queueFor) : runLabel(t, isRunning, queuesOnEnter);
  const hint = queued ? queueTitle(t, queueFor) : runTitle(t, isRunning, queuesOnEnter);
  return (
    <ShortcutTooltip
      label={label}
      content={hint && <span className="inline-block max-w-xs align-middle">{hint}</span>}
      keys={SEND_KEYS}
      alignRight
      className="composer-send-slot"
    >
      <button
        type="button"
        data-composer-action="filled"
        onClick={queuesOnEnter && onQueue ? onQueue : onSend}
        disabled={!canSend}
        aria-label={label}
        aria-description={hint}
        aria-busy={sending}
        data-queue-for={queued ? queueFor : undefined}
        className={cn(
          PRIMARY,
          isRunning || queued ? "px-2 text-[12px] font-medium" : "w-(--composer-instrument-size)",
          joinsMenu ? "rounded-l-md rounded-r-none" : "rounded-md",
        )}
      >
        <SendActionContent
          t={t}
          sending={sending}
          queued={queued}
          queueFor={queueFor}
          isRunning={isRunning}
          queuesOnEnter={queuesOnEnter}
        />
      </button>
    </ShortcutTooltip>
  );
}

/** What the main button shows: a spinner while sending, else its glyph and, for Steer or Queue, its word. */
function SendActionContent({
  t,
  sending,
  queued,
  queueFor,
  isRunning,
  queuesOnEnter,
}: {
  t: UiTranslator;
  sending: boolean;
  queued: boolean;
  queueFor: string | null;
  isRunning: boolean;
  queuesOnEnter: boolean;
}) {
  if (sending) return <Loader2 className="size-3.5 animate-spin" />;
  if (queued) {
    return (
      <>
        <ListPlus className="size-3.5" />
        <span className="max-w-[12rem] truncate @max-[30rem]:hidden">
          {queueLabel(t, queueFor)}
        </span>
      </>
    );
  }
  if (!isRunning) return <Send className="size-3.5" />;
  return (
    <>
      {queuesOnEnter ? <ListPlus className="size-3.5" /> : <CornerDownRight className="size-3.5" />}
      <span className="@max-[30rem]:hidden">
        {queuesOnEnter
          ? t("conversation.composer.promptBarActions.queue", "Queue")
          : t("conversation.composer.promptBarActions.steer", "Steer")}
      </span>
    </>
  );
}

function StopAction({
  onStop,
  stopping,
}: Pick<PromptBarActionsProps, "onStop"> & { stopping: boolean }) {
  const { t } = useUiTranslation();
  // Stop is the binding pressed twice.
  const stopKeys = useShortcutKeys("agent-stop");
  return (
    <ShortcutTooltip
      label={t("conversation.composer.promptBarActions.stopTheAgent", "Stop the agent")}
      keys={[...stopKeys, ...stopKeys]}
      className="composer-stop-slot"
    >
      <button
        type="button"
        data-composer-action
        onClick={onStop}
        disabled={stopping}
        aria-busy={stopping}
        aria-label={
          stopping
            ? t("conversation.composer.promptBarActions.stoppingAgent", "Stopping agent")
            : t("conversation.composer.promptBarActions.stopAgent", "Stop agent")
        }
        className="flex h-(--composer-instrument-size) shrink-0 items-center gap-1.5 rounded-md bg-destructive/12 px-2 text-[12px] font-medium text-destructive transition-colors hover:bg-destructive/22 disabled:opacity-60"
      >
        {stopping ? (
          <Loader2 className="size-3.5 animate-spin" />
        ) : (
          <Square className="size-3.5 fill-current" />
        )}
        <span className="@max-[30rem]:hidden">
          {stopping
            ? t("conversation.composer.promptBarActions.stopping", "Stopping…")
            : t("conversation.composer.promptBarActions.stop", "Stop")}
        </span>
      </button>
    </ShortcutTooltip>
  );
}

function queueLabel(t: UiTranslator, machine: string | null): string {
  return t("conversation.composer.promptBarActions.queueFor", "Queue for {{machine}}", {
    machine: machine ?? "",
  });
}

function queueTitle(t: UiTranslator, machine: string | null): string {
  return t(
    "conversation.composer.promptBarActions.queueForTitle",
    "{{machine}} is offline: this machine keeps the prompt and starts the conversation there once it is back",
    { machine: machine ?? "" },
  );
}

function runLabel(t: UiTranslator, isRunning: boolean, queuesOnEnter: boolean): string {
  if (!isRunning) return t("conversation.composer.promptBarActions.sendMessage", "Send message");
  return queuesOnEnter
    ? t(
        "conversation.composer.promptBarActions.queueMessage",
        "Queue this message for after the turn",
      )
    : t("conversation.composer.promptBarActions.steerMessage", "Steer the agent with this message");
}

function runTitle(t: UiTranslator, isRunning: boolean, queuesOnEnter: boolean): string | undefined {
  if (!isRunning) return undefined;
  return queuesOnEnter
    ? t(
        "conversation.composer.promptBarActions.queueTitle",
        "This agent can't take messages mid-turn: it gets this one when the turn ends",
      )
    : t(
        "conversation.composer.promptBarActions.steerTitle",
        "Steer: the agent reads it at its next step",
      );
}
