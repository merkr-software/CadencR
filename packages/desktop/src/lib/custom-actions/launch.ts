import { translateUi as t } from "@/lib/i18n/ui";
import { toast } from "@/lib/toast";

import {
  cancelCustomActionRun,
  getCustomActionRuns,
  getGetCustomActionVariablesQueryOptions,
  getGetCustomActionVariablesQueryKey,
  resolveCommand,
  runCustomAction,
  setCustomActionVariable,
} from "@/api/generated";
import { apiErrorMessage } from "@/lib/api-errors";
import { invalidateCustomActionRunQueries } from "@/lib/custom-action-queries";
import { trackFeature, trackPane } from "@/lib/feature-usage";
import { queryClient } from "@/lib/queryClient";
import { STOPPED_EXIT_CODE } from "./run-state";
import { useTerminalStore } from "@/hooks/useTerminalState";
import { isViewingFeature } from "@/lib/notify-agent-done";
import { activateBuiltinFeatureTab } from "@/lib/plugin-tabs/builtin-fallback";
import {
  useCustomActionsUiStore,
  type CustomActionLaunchTarget,
} from "@/stores/custom-actions-ui-store";

/** Variables the command references that have no non-blank value. */
export function missingVariables(
  names: readonly string[],
  values: Record<string, string>,
): string[] {
  return names.filter((name) => (values[name] ?? "").trim() === "");
}

async function storedVariables(target: CustomActionLaunchTarget): Promise<Record<string, string>> {
  const stored = await queryClient.fetchQuery(
    getGetCustomActionVariablesQueryOptions(target.action.id, { feature_id: target.featureId }),
  );
  return Object.fromEntries(stored.map((variable) => [variable.var_name, variable.value]));
}

/**
 * Run an action in a conversation — the one entry point for the launcher, its
 * menu, the command palette and the shortcuts.
 *
 * An action whose `${VAR}`s are not all set for this conversation asks for
 * them first (and so does `promptVariables`, the "Run with…" gesture), so a
 * run never starts only to fail on a missing value. `showOutput` means the
 * gesture came from the action's page in the launcher menu: the menu closes
 * under the variables dialog and comes back on that page once the run starts.
 */
export async function launchCustomAction(
  target: CustomActionLaunchTarget,
  options: { promptVariables?: boolean; showOutput?: boolean } = {},
): Promise<void> {
  const showOutput = options.showOutput ?? false;
  const { action, projectId, featureId } = target;
  if (action.variable_names.length > 0) {
    let values: Record<string, string>;
    try {
      values = await storedVariables(target);
    } catch (error) {
      toast.error(
        t("customActions.launch.variablesError", "{{name}}: {{error}}", {
          name: action.name,
          error: apiErrorMessage(
            error,
            t("customActions.launch.variablesUnavailable", "could not read its variables"),
          ),
        }),
        { scope: { projectId, featureId } },
      );
      return;
    }
    if (options.promptVariables || missingVariables(action.variable_names, values).length > 0) {
      const store = useCustomActionsUiStore.getState();
      if (showOutput) store.closeMenu();
      store.openVariablesPrompt({ target, values, showOutput });
      return;
    }
  }
  await startCustomAction(target, showOutput);
}

/** Save the values typed in the variables dialog, then run. */
export async function saveVariablesAndLaunch(
  target: CustomActionLaunchTarget,
  values: Record<string, string>,
  stored: Record<string, string>,
  showOutput = false,
): Promise<void> {
  const changed = Object.entries(values).filter(([name, value]) => stored[name] !== value);
  await Promise.all(
    changed.map(([name, value]) =>
      setCustomActionVariable(
        target.action.id,
        { var_name: name, value },
        { feature_id: target.featureId },
      ),
    ),
  );
  void queryClient.invalidateQueries({
    queryKey: getGetCustomActionVariablesQueryKey(target.action.id, {
      feature_id: target.featureId,
    }),
  });
  await startCustomAction(target, showOutput);
}

async function startCustomAction(
  target: CustomActionLaunchTarget,
  showOutput: boolean,
): Promise<void> {
  const { action, featureId, projectId } = target;
  const store = useCustomActionsUiStore.getState();
  store.setStarting(action.id, featureId, true);
  try {
    if (action.run_in_terminal) {
      const { command } = await resolveCommand(action.id, { feature_id: featureId });
      // Written verbatim to a fresh terminal split: the newline executes it.
      useTerminalStore.getState().sendToTerminal(featureId, `${command}\n`);
      activateBuiltinFeatureTab(featureId, "terminal");
      // The service only sees (and counts) a background run.
      trackFeature("custom_action_run");
      trackPane(featureId, "terminal");
      return;
    }
    const { run_id: runId } = await runCustomAction(action.id, { feature_id: featureId });
    store.trackRun(runId, { actionId: action.id, actionName: action.name, featureId, projectId });
    if (showOutput) store.openMenu(featureId, action.id);
    invalidateCustomActionRunQueries({ queryClient, projectId, actionId: action.id, featureId });
  } catch (error) {
    toast.error(
      t("customActions.launch.didNotStart", "{{name}} did not start: {{error}}", {
        name: action.name,
        error: apiErrorMessage(error, t("common.unknownError", "Unknown error")),
      }),
      { scope: { projectId, featureId } },
    );
  } finally {
    useCustomActionsUiStore.getState().setStarting(action.id, featureId, false);
  }
}

/** Interrupt a background run (Ctrl-C, escalating to SIGKILL server-side). */
export async function stopCustomActionRun(
  { action, projectId, featureId }: CustomActionLaunchTarget,
  runId: number,
): Promise<void> {
  try {
    await cancelCustomActionRun(action.id, runId);
  } catch (error) {
    toast.error(
      t("customActions.launch.couldNotStop", "Could not stop {{name}}: {{error}}", {
        name: action.name,
        error: apiErrorMessage(error, t("common.unknownError", "Unknown error")),
      }),
      { scope: { projectId, featureId } },
    );
  }
}

/**
 * Open a conversation's launcher menu on an action's details: its output,
 * runs and settings. From another conversation (a toast), go there first.
 */
export function showCustomActionOutput(target: {
  featureId: number;
  projectId: number;
  actionId: number;
}): void {
  const { featureId, projectId, actionId } = target;
  useCustomActionsUiStore.getState().openMenu(featureId, actionId);
  if (isViewingFeature(featureId)) return;
  // Imported lazily: the router pulls in every route this module is reachable
  // from, and the navigation helper the session stores.
  Promise.all([import("@/router"), import("@/components/project-feature-navigation")])
    .then(([{ router }, { navigateToFeatureIdOrHome }]) =>
      navigateToFeatureIdOrHome(router.navigate, projectId, featureId),
    )
    .catch((error: unknown) => {
      const store = useCustomActionsUiStore.getState();
      if (store.menu?.featureId === featureId) store.closeMenu();
      toast.error(t("customActions.launch.openError", "Could not open the conversation"), {
        scope: { projectId, featureId },
        description: apiErrorMessage(
          error,
          t("customActions.launch.navigationFailed", "navigation failed"),
        ),
      });
    });
}

/**
 * Announce the end of a background run this client started, with a way back
 * to its output. Runs started elsewhere (a schedule, another device) only
 * update the launcher's status.
 */
export async function announceFinishedRun(runId: number): Promise<void> {
  const tracked = useCustomActionsUiStore.getState().untrackRun(runId);
  if (!tracked) return;
  const { projectId, featureId } = tracked;
  const scope = { projectId, featureId };
  const showOutput = () => ({
    label: t("customActions.launch.showOutput", "Show output"),
    onClick: () => showCustomActionOutput(tracked),
  });
  try {
    const runs = await getCustomActionRuns(tracked.actionId, {
      feature_id: featureId,
      limit: 5,
    });
    const run = runs.find((candidate) => candidate.id === runId);
    if (run?.exit_code === 0) {
      toast.success(
        t("customActions.launch.passed", "{{name}} passed", { name: tracked.actionName }),
        {
          scope,
          action: showOutput(),
        },
      );
    } else if (run?.exit_code === STOPPED_EXIT_CODE) {
      toast(t("customActions.launch.stopped", "{{name}} stopped", { name: tracked.actionName }), {
        scope,
        action: showOutput(),
      });
    } else {
      const message =
        run?.exit_code == null
          ? t("customActions.launch.failed", "{{name}} failed", { name: tracked.actionName })
          : t("customActions.launch.failedWithExit", "{{name}} failed (exit {{exit}})", {
              name: tracked.actionName,
              exit: run.exit_code,
            });
      toast.error(message, {
        scope,
        action: showOutput(),
      });
    }
  } catch (error) {
    toast.error(
      t(
        "customActions.launch.resultUnavailable",
        "{{name}} finished, but its result could not be read",
        { name: tracked.actionName },
      ),
      {
        scope,
        description: apiErrorMessage(error, t("common.unknownError", "Unknown error")),
        action: showOutput(),
      },
    );
  }
}
