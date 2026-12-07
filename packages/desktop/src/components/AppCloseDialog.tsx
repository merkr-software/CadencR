import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import type { ReactElement } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ActiveCloseWork } from "@/api/generated";
import type { AppCloseState } from "@/hooks/useAppClose";
import { useRestartResumeEnabled } from "@/lib/restart-resume-setting";

function quitEffect(t: UiTranslator, resumeEnabled: boolean): string {
  if (!resumeEnabled) {
    return t(
      "shell.close.stopsWork",
      "Quitting stops active turns and the background work Cadencr manages. You can resume them from their conversations.",
    );
  }
  return t(
    "shell.close.resumesTurns",
    "Turns in progress pick up where they left off the next time Cadencr starts. Background work stops and stays stopped until you resume it from its conversation.",
  );
}

function description(
  t: UiTranslator,
  count: number | undefined,
  quitting: boolean,
  resumeEnabled: boolean,
): string {
  const work =
    count === undefined
      ? t("shell.close.workUnavailable", "Cadencr could not list the active agents.")
      : t("shell.close.working", "{{count}} agents are still working.", {
          count,
          defaultValue_one: "1 agent is still working.",
        });
  const effect = quitting
    ? quitEffect(t, resumeEnabled)
    : t(
        "shell.close.continuesWork",
        "Active turns and background work continue while Cadencr stays in the Dock.",
      );
  return `${work} ${effect}`;
}

function AgentList({ agents }: { agents: readonly ActiveCloseWork[] }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <ul className="max-h-60 space-y-1.5 overflow-auto rounded-md border border-border/70 px-3 py-2.5 text-sm">
      {agents.map((agent) => (
        <li key={agent.session_id} className="flex min-w-0 items-center gap-2">
          <Loader2 className="size-3.5 shrink-0 animate-spin text-blue-500" aria-hidden />
          <span className="truncate text-foreground">
            {agent.label_uses_fallback
              ? t("shell.close.untitled", "Untitled conversation")
              : agent.label}
          </span>
          {agent.waiting_on_you && (
            <span className="shrink-0 text-xs text-muted-foreground">
              {t("shell.close.waiting", "waiting on you")}
            </span>
          )}
          {agent.background_only && (
            <span className="shrink-0 text-xs text-muted-foreground">
              {t("shell.close.backgroundWork", "background work")}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * Confirms closing while conversations are still working. Quitting resumes
 * the turns in progress on the next launch by default; the user can stop
 * them instead. Background work alone never resumes after a quit.
 */
export function AppCloseDialog({ state }: { state: AppCloseState }): ReactElement | null {
  if (!state.request) return null;
  return <OpenAppCloseDialog state={state} quitting={state.request.quitting} />;
}

function OpenAppCloseDialog({
  state,
  quitting,
}: {
  state: AppCloseState;
  quitting: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  // Mounted only while open: the root must not subscribe to the setting.
  const { enabled: resumeEnabled } = useRestartResumeEnabled();
  const { agents, cancel, close } = state;
  const stop = () => close({ resumeAgents: false });
  const resume = () => close({ resumeAgents: true });

  return (
    <Dialog open onOpenChange={(open) => !open && cancel()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {quitting
              ? t("shell.close.quitTitle", "Quit Cadencr?")
              : t("shell.close.windowTitle", "Close the window?")}
          </DialogTitle>
          <DialogDescription>
            {description(t, agents?.length, quitting, resumeEnabled)}
          </DialogDescription>
        </DialogHeader>
        {agents && <AgentList agents={agents} />}
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="ghost" onClick={cancel}>
            {t("common.cancel", "Cancel")}
          </Button>
          {!quitting ? (
            <Button autoFocus onClick={resume}>
              {t("shell.window.close", "Close window")}
            </Button>
          ) : resumeEnabled ? (
            <>
              <Button variant="outline" onClick={stop}>
                {t("shell.close.stopAndQuit", "Stop agents and quit")}
              </Button>
              <Button autoFocus onClick={resume}>
                {t("shell.close.resumeAndQuit", "Quit and resume on next launch")}
              </Button>
            </>
          ) : (
            <Button autoFocus onClick={stop}>
              {t("shell.close.stopAndQuit", "Stop agents and quit")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
