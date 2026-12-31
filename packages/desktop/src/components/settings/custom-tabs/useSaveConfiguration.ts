import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";

import { usePluginTabPutConfiguration, type PluginTabSummary } from "@/api/generated";
import { apiErrorCode, apiErrorDetailString, toastError } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import { invalidateByUrlPrefix } from "@/lib/queryClient";

import { useKeptSaves } from "./kept-drafts";

/** The service's question about a site the user entered: may the plugin contact it? */
export interface OriginQuestion {
  origin: string;
  answer: (allowed: boolean) => void;
}

/** One `origin` setting is asked about per refusal; a manifest declares a handful at most. */
const MAX_QUESTIONS = 8;

/**
 * PUT one slot (a scope, or one project of it); the service's validation
 * message stays inline, anything else is a toast. Each slot's save is its
 * own: one settling must not unlock another's form. A new site is saved only
 * once the user agreed to `originQuestion`.
 */
export function useSaveConfiguration(tab: PluginTabSummary) {
  const queryClient = useQueryClient();
  const { mutateAsync } = usePluginTabPutConfiguration();
  const { of, update } = useKeptSaves();
  const { question: originQuestion, ask } = useOriginQuestions();

  /** `false` when the user refused a site: nothing was saved. */
  const put = useCallback(
    async (projectId: number | null, values: Record<string, unknown>): Promise<boolean> => {
      const acknowledged: string[] = [];
      for (;;) {
        try {
          await mutateAsync({
            id: tab.id,
            data: {
              values,
              ...(acknowledged.length > 0 ? { acknowledged_origins: acknowledged } : {}),
            },
            ...(projectId === null ? {} : { params: { project_id: projectId } }),
          });
          return true;
        } catch (error: unknown) {
          const origin = unacknowledgedOrigin(error);
          if (!origin || acknowledged.length >= MAX_QUESTIONS) throw error;
          if (!(await ask(origin))) return false;
          acknowledged.push(origin);
        }
      }
    },
    [ask, mutateAsync, tab.id],
  );

  /**
   * `true` once saved and reloaded. `saving` lasts until then, so the form
   * stays locked and no edit made meanwhile is reset with the saved draft.
   */
  const run = useCallback(
    async (slot: string, projectId: number | null, values: Record<string, unknown>) => {
      update(slot, { saving: true, error: null });
      try {
        if (!(await put(projectId, values))) {
          update(slot, { saving: false });
          return false;
        }
      } catch (error: unknown) {
        if (apiErrorCode(error) === "PLUGIN_TAB_CONFIG_INVALID") {
          update(slot, { error: { cause: error } });
        } else {
          toastError(
            error,
            translateUi(
              "customTabs.customTabConfiguration.saveError",
              "Could not save the settings of “{{name}}”",
              { name: tab.name },
            ),
          );
        }
        update(slot, { saving: false });
        return false;
      }
      toast.success(
        translateUi("customTabs.customTabConfiguration.saveSuccess", "“{{name}}” settings saved", {
          name: tab.name,
        }),
      );
      try {
        await invalidateByUrlPrefix(queryClient, `/api/plugin-tabs/${tab.id}/configuration`);
      } catch (error: unknown) {
        // Saved either way; a failed reload only leaves the form showing the old values.
        toastError(
          error,
          translateUi(
            "customTabs.customTabConfiguration.savedReloadError",
            "Saved, but the settings could not be reloaded",
          ),
        );
      } finally {
        update(slot, { saving: false });
      }
      return true;
    },
    [put, queryClient, tab.id, tab.name, update],
  );

  return useMemo(() => ({ run, of, originQuestion }), [of, originQuestion, run]);
}

/**
 * One question at a time: two scopes can be saved together. A form that goes
 * away (scrolled out of the list) can no longer ask, so it answers no: its
 * save must end, or the kept form would come back locked.
 */
function useOriginQuestions(): {
  question: OriginQuestion | null;
  ask: (origin: string) => Promise<boolean>;
} {
  const [questions, setQuestions] = useState<readonly OriginQuestion[]>([]);
  const pending = useRef<Set<OriginQuestion> | null>(null);
  useEffect(() => {
    const asked = new Set<OriginQuestion>();
    pending.current = asked;
    return () => {
      pending.current = null;
      for (const question of asked) question.answer(false);
    };
  }, []);
  const ask = useCallback(
    (origin: string) =>
      new Promise<boolean>((resolve) => {
        const asked = pending.current;
        if (!asked) {
          resolve(false);
          return;
        }
        const question: OriginQuestion = {
          origin,
          answer: (allowed) => {
            asked.delete(question);
            setQuestions((others) => others.filter((other) => other !== question));
            resolve(allowed);
          },
        };
        asked.add(question);
        setQuestions((others) => [...others, question]);
      }),
    [],
  );
  return { question: questions[0] ?? null, ask };
}

function unacknowledgedOrigin(error: unknown): string | null {
  return apiErrorCode(error) === "PLUGIN_TAB_ORIGIN_UNACKNOWLEDGED"
    ? apiErrorDetailString(error, "origin")
    : null;
}
