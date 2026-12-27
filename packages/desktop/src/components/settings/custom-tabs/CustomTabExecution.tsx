import { UiTrans, useUiTranslation } from "@/lib/i18n/ui";
import { AlertTriangle, CpuIcon, TerminalIcon } from "lucide-react";
import type { PluginTabSummary, TabCommand } from "@/api/generated";
import { backendBinaries } from "@/components/plugin-tabs/plugin-tab-access";
import {
  BLOCKING_BANNER_CLASS,
  WARNING_BANNER_CLASS,
} from "@/components/settings/SettingsWarningsBanner";
import { cn } from "@/lib/utils";
import { NewMark } from "./CustomTabUpdateChanges";
import type { AddedAccess } from "./update-changes";

type ExecutionTab = Pick<PluginTabSummary, "commands" | "backend" | "page">;

/**
 * What a tab may run beyond its page: the programs Cadencr runs for it, and
 * its native backend. Shown under the permissions on the card and in the
 * consent dialog, with what each one really means — nothing when the tab is
 * read-only. Reviewing an update, `added` marks what the installed version
 * did not run.
 */
export function CustomTabExecution({
  tab,
  added,
}: {
  tab: ExecutionTab;
  added?: AddedAccess;
}): React.JSX.Element | null {
  if (tab.commands.length === 0 && !tab.backend) return null;
  return (
    <div className="space-y-3">
      <CommandsAccess commands={tab.commands} isPage={tab.page != null} added={added?.commands} />
      <BackendAccess tab={tab} isNew={added?.backend ?? false} />
    </div>
  );
}

function CommandsAccess({
  commands,
  isPage,
  added,
}: {
  commands: ExecutionTab["commands"];
  isPage: boolean;
  added?: ReadonlySet<string>;
}) {
  const { t } = useUiTranslation();
  if (commands.length === 0) return null;
  return (
    <div className="flex items-start gap-2.5">
      <TerminalIcon className="mt-0.5 size-3.5 shrink-0 text-[var(--acc-yellow)]" aria-hidden />
      <div className="min-w-0 space-y-1.5">
        <p className="text-xs font-medium leading-tight">
          {t(
            "customTabs.customTabExecution.runsCommandsOnYourComputer",
            "Runs commands on your computer",
          )}
        </p>
        <ul
          className="space-y-2"
          aria-label={t("customTabs.customTabExecution.commands", "Commands")}
        >
          {commands.map((command) => (
            <li key={command.program} className="text-xs leading-snug text-muted-foreground">
              <span className="mr-1.5 rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10.5px] text-foreground">
                {command.program}
              </span>
              {added?.has(command.program) ? <NewMark className="ml-0 mr-1.5" /> : null}
              {command.reasoning}
              <CommandReach command={command} />
            </li>
          ))}
        </ul>
        <p className={cn(WARNING_BANNER_CLASS, "text-xs leading-snug")}>
          {isPage ? (
            <UiTrans
              i18nKey="customPages.commands.warning"
              defaults="Cadencr runs these programs for the page, without a shell, in a folder of the page's own. The page chooses their arguments, within what is shown above. Most programs can run any code from their arguments (<git/> aliases, <find/>, <ssh/> options), so only turn it on if you trust it with what you can do."
              components={PROGRAM_EXAMPLES}
            />
          ) : (
            <UiTrans
              i18nKey="customTabs.customTabExecution.commandsWarning"
              defaults="Cadencr runs these programs for the tab, without a shell, in this conversation's folder. The tab chooses their arguments, within what is shown above. Most programs can run any code from their arguments (<git/> aliases, <find/>, <ssh/> options), so only turn it on if you trust it with what you can do."
              components={PROGRAM_EXAMPLES}
            />
          )}
        </p>
      </div>
    </div>
  );
}

const PROGRAM_EXAMPLES = {
  git: <span className="font-mono">git</span>,
  find: <span className="font-mono">find -exec</span>,
  ssh: <span className="font-mono">ssh</span>,
};

/** With which arguments Cadencr runs the program, and whether it may outlive the request. */
function CommandReach({ command }: { command: TabCommand }): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <span className="mt-1 block space-y-1">
      {command.allowed_args ? (
        <span className="block">
          {t("customTabs.customTabExecution.onlyStartingWith", "Only when it starts with:")}
          {command.allowed_args.map((words) => {
            const line = [command.program, ...words].join(" ");
            return (
              <span key={line} className="block break-all pl-2 font-mono text-[10.5px]">
                {line} …
              </span>
            );
          })}
        </span>
      ) : (
        <span className="block">
          {t("customTabs.customTabExecution.anyArguments", "With any arguments.")}
        </span>
      )}
      {command.long_running ? (
        <span className="block">
          {t(
            "customPages.commands.longRunning",
            "Can keep running in the background, until you stop it, turn the page off or quit Cadencr.",
          )}
        </span>
      ) : null}
    </span>
  );
}

function BackendAccess({ tab, isNew }: { tab: ExecutionTab; isNew: boolean }) {
  const { t } = useUiTranslation();
  const { backend } = tab;
  if (!backend) return null;
  return (
    <div className="flex items-start gap-2.5">
      <CpuIcon className="mt-0.5 size-3.5 shrink-0 text-[var(--acc-red)]" aria-hidden />
      <div className="min-w-0 space-y-1.5">
        <p className="text-xs font-medium leading-tight">
          {t("customTabs.customTabExecution.nativeCodeReach", "Runs native code with your rights")}
          {isNew ? <NewMark /> : null}
        </p>
        <p className="text-xs leading-snug text-muted-foreground">
          <span className="mr-1.5 break-all rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10.5px] text-foreground">
            {backendBinaries(backend)}
          </span>
          {backend.reasoning}
        </p>
        <p
          role="note"
          className={cn(BLOCKING_BANNER_CLASS, "flex items-start gap-2 text-xs leading-snug")}
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-[var(--acc-red)]" aria-hidden />
          <span>
            {t(
              "customTabs.customTabExecution.thisProgramRunsOnYourComputerAs",
              "This program runs on your computer as you: it can read and change any of your files, start other programs and use the network. Cadencr does not sandbox it. Only its access to Cadencr data is limited, to the permissions above.",
            )}
          </span>
        </p>
      </div>
    </div>
  );
}
