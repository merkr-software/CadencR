import { translateUi } from "@/lib/i18n/ui";
import { useCallback, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import {
  getPluginTabGetQueryOptions,
  usePluginTabConsent,
  usePluginTabSetEnablement,
  type PluginTabPendingUpdate,
  type PluginTabSummary,
} from "@/api/generated";
import { apiErrorCode, apiErrorMessage, toastError } from "@/lib/api-errors";
import { PLUGIN_TAB_ERROR } from "@/lib/plugin-tabs/error-codes";
import { refreshPluginTabsOrToast } from "@/lib/plugin-tabs/live-instances";
import { canTurnOn, type ProjectOverride } from "./custom-tab-model";

/** A consent the user is being asked for, and the switch it unlocks. */
export interface ConsentRequest {
  tab: PluginTabSummary;
  /** The switch turned on once consent is recorded; `null` = consent only. */
  enable: { projectId: number | null } | null;
  /** The manifest (or the staged update) changed while the previous dialog was open. */
  stale: boolean;
  /**
   * A staged marketplace update under review: the dialog shows what it would
   * run, and accepting it records its hash, which makes it the installed one.
   */
  update: PluginTabPendingUpdate | null;
  /** It opened by itself after an install: a key meant for something else must not accept it. */
  unprompted?: boolean;
}

export interface CustomTabEnablement {
  /** Flip the global switch (`projectId = null`) or a project override (`null` = inherit). */
  change: (tab: PluginTabSummary, projectId: number | null, enabled: ProjectOverride) => void;
  /** Ask for consent without changing a switch (a tab whose permissions widened). */
  review: (tab: PluginTabSummary) => void;
  /** Review the marketplace update staged for this tab (`tab.pending_update`). */
  reviewUpdate: (tab: PluginTabSummary) => void;
  /**
   * Turn on pages that were just installed, in turn, asking for what each one
   * still needs. A page its plugin already allows needs nothing more; one the
   * user turned off stays off, and declining leaves the rest of them off too.
   */
  turnOnInstalled: (pageIds: readonly string[]) => void;
  request: ConsentRequest | null;
  /** Record consent; `trustsCode` = the user ticked "I trust this code" (commands, native code). */
  accept: (trustsCode: boolean) => void;
  cancel: () => void;
  accepting: boolean;
  /** `<tab id>:<project id | "global">` of the switch being written. */
  pendingKey: string | null;
}

export function enablementKey(tabId: string, projectId: number | null): string {
  return `${tabId}:${projectId ?? "global"}`;
}

/** The answers that mean "what you reviewed is no longer what would be recorded". */
const STALE_CODES: ReadonlySet<string> = new Set([
  PLUGIN_TAB_ERROR.consentStale,
  PLUGIN_TAB_ERROR.updateChanged,
]);

interface FreshRequestOptions {
  /** The switch the consent unlocks (`ConsentRequest.enable`). */
  enable: ConsentRequest["enable"];
  /** What the user reviewed changed meanwhile: the dialog says so. */
  stale: boolean;
  /** Open on the staged update rather than the installed version. */
  update: boolean;
  unprompted?: boolean;
}

/** The tab's summary as the service has it now; `null` once the user was told why not. */
function useFreshTab() {
  const queryClient = useQueryClient();
  return useCallback(
    async (tabId: string): Promise<PluginTabSummary | null> => {
      try {
        return await queryClient.fetchQuery({
          ...getPluginTabGetQueryOptions(tabId),
          staleTime: 0,
        });
      } catch (error: unknown) {
        toastError(
          error,
          translateUi(
            "customTabs.enablement.reloadPermissionsError",
            "Could not reload the custom tab's permissions",
          ),
        );
        return null;
      }
    },
    [queryClient],
  );
}

/** The consent being asked for, and what opens it without touching a switch. */
function useConsentRequest() {
  const [request, setShown] = useState<ConsentRequest | null>(null);
  // What is open between two renders too: one question is asked at a time.
  const openRequest = useRef<ConsentRequest | null>(null);
  const setRequest = useCallback((next: ConsentRequest | null): void => {
    openRequest.current = next;
    setShown(next);
  }, []);
  const readFresh = useFreshTab();
  /**
   * Ask from a refetched summary: the dialog then shows what the service would
   * record now. An update that is no longer staged closes it and says so. A
   * question closed or opened during the read stands.
   */
  const openFresh = useCallback(
    async (tabId: string, options: FreshRequestOptions): Promise<void> => {
      const { update, ...asked } = options;
      const before = openRequest.current;
      const fresh = await readFresh(tabId);
      if (openRequest.current !== before) return;
      if (update && fresh && !fresh.pending_update)
        toast.info(
          translateUi(
            "customTabs.enablement.updateNoLongerWaiting",
            "The update to “{{name}}” is no longer waiting for review.",
            { name: fresh.name },
          ),
        );
      const staged = (update && fresh?.pending_update) || null;
      setRequest(fresh && (staged || !update) ? { ...asked, tab: fresh, update: staged } : null);
    },
    [readFresh, setRequest],
  );
  const review = useCallback(
    (tab: PluginTabSummary): void => setRequest({ tab, enable: null, stale: false, update: null }),
    [setRequest],
  );
  const reviewUpdate = useCallback(
    (tab: PluginTabSummary): void => {
      if (tab.pending_update)
        setRequest({ tab, enable: null, stale: false, update: tab.pending_update });
    },
    [setRequest],
  );
  const openers = useMemo(() => ({ review, reviewUpdate }), [review, reviewUpdate]);
  return { request, openRequest, setRequest, readFresh, openFresh, openers };
}

type Consent = ReturnType<typeof useConsentRequest>;

function reportBlockedConsent(name: string, error: unknown): void {
  toast.error(
    translateUi("customTabs.enablement.blocked", "“{{name}}” is blocked by Cadencr", {
      name,
    }),
    {
      description: apiErrorMessage(
        error,
        translateUi(
          "customTabs.enablement.blockedReason",
          "This version is on the revocation list.",
        ),
      ),
    },
  );
}

/** Writes a switch; a consent missing after all is asked for instead. */
function useSwitch(openFresh: Consent["openFresh"]) {
  const { mutateAsync, isPending } = usePluginTabSetEnablement();
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const put = useCallback(
    async (
      tab: PluginTabSummary,
      projectId: number | null,
      enabled: ProjectOverride,
      unprompted?: boolean,
    ): Promise<void> => {
      setPendingKey(enablementKey(tab.id, projectId));
      try {
        await mutateAsync({ id: tab.id, data: { project_id: projectId, enabled } });
      } catch (error: unknown) {
        // The list was older than the consent table: ask now, then retry.
        if (apiErrorCode(error) === PLUGIN_TAB_ERROR.consentRequired) {
          const enable = { projectId };
          await openFresh(tab.id, { enable, stale: false, update: false, unprompted });
        } else {
          toastError(
            error,
            translateUi(
              "customTabs.enablement.saveError",
              "Could not change where “{{name}}” is on",
              { name: tab.name },
            ),
          );
        }
      } finally {
        setPendingKey(null);
        await refreshPluginTabsOrToast();
      }
    },
    [mutateAsync, openFresh],
  );
  return { put, pendingKey, isPending };
}

/**
 * The pages just installed, by install, each turned on or asked about when its
 * turn comes: never over a question that is already open, and never lost to it.
 */
function useInstalledPages(consent: Consent, put: ReturnType<typeof useSwitch>["put"]) {
  const { openRequest, readFresh, setRequest } = consent;
  // The first install is the one being asked about.
  const installs = useRef<string[][]>([]);
  const running = useRef(false);

  /** Go on with the pages that wait, up to the next question. */
  const proceed = useCallback(async (): Promise<void> => {
    if (running.current) return;
    running.current = true;
    try {
      while (installs.current.length > 0 && !openRequest.current) {
        const id = installs.current[0].shift();
        if (id === undefined) {
          installs.current.shift();
          continue;
        }
        const page = await readFresh(id);
        if (!page || !canTurnOn(page) || page.enablement.global === false) continue;
        if (!page.enablement.consent_required) {
          // Allowed already, by its plugin's other parts or before a removal.
          if (page.enablement.global == null) await put(page, null, true, true);
        } else if (openRequest.current) {
          installs.current[0].unshift(id);
        } else {
          const enable = { projectId: null };
          setRequest({ tab: page, enable, stale: false, update: null, unprompted: true });
        }
      }
    } finally {
      running.current = false;
    }
  }, [openRequest, put, readFresh, setRequest]);

  const turnOnInstalled = useCallback(
    (pageIds: readonly string[]): void => {
      installs.current.push([...pageIds]);
      void proceed();
    },
    [proceed],
  );
  const cancel = useCallback((): void => {
    if (openRequest.current?.unprompted) installs.current.shift();
    setRequest(null);
    void proceed();
  }, [openRequest, proceed, setRequest]);
  return { turnOnInstalled, cancel, proceed };
}

/**
 * Switching a tab on is gated by consent (`docs/CUSTOM_TABS.md` §4.2): the
 * dialog comes first whenever the tab has no consent at its current
 * permissions hash, and only an accepted consent is followed by the switch.
 * A manifest that widened in the meantime makes the service refuse the
 * consent (`PLUGIN_TAB_CONSENT_STALE`); the dialog then shows the fresh
 * permissions instead of silently enabling what the user never saw. A
 * staged marketplace update is accepted the same way, at its own hash.
 */
export function useCustomTabEnablement(): CustomTabEnablement {
  const { mutateAsync: putConsent, isPending: recording } = usePluginTabConsent();
  const consent = useConsentRequest();
  const { request, setRequest, openFresh, openers } = consent;
  const { put, pendingKey, isPending: switching } = useSwitch(openFresh);
  const { turnOnInstalled, cancel, proceed } = useInstalledPages(consent, put);

  const change = useCallback(
    (tab: PluginTabSummary, projectId: number | null, enabled: ProjectOverride): void => {
      if (enabled === true && tab.enablement.consent_required) {
        setRequest({ tab, enable: { projectId }, stale: false, update: null });
        return;
      }
      void put(tab, projectId, enabled);
    },
    [put, setRequest],
  );

  const accept = useCallback(
    (trustsCode: boolean): void => {
      if (!request) return;
      const { tab, enable, update, unprompted } = request;
      const hash = update ? update.permissions_hash : (tab.permissions_hash ?? "");
      putConsent({ id: tab.id, data: { permissions_hash: hash, trusts_code: trustsCode } })
        .then(async () => {
          setRequest(null);
          if (enable) await put(tab, enable.projectId, true, unprompted);
          else await refreshPluginTabsOrToast();
        })
        .catch(async (error: unknown) => {
          const code = apiErrorCode(error) ?? "";
          if (STALE_CODES.has(code)) {
            await openFresh(tab.id, { enable, stale: true, update: update !== null, unprompted });
            return;
          }
          if (code === PLUGIN_TAB_ERROR.blocked) {
            // Nothing to allow any more: the version is on the revocation list.
            setRequest(null);
            reportBlockedConsent(tab.name, error);
            await refreshPluginTabsOrToast();
            return;
          }
          toastError(
            error,
            translateUi(
              "customTabs.enablement.consentError",
              "Could not record your consent for “{{name}}”",
              { name: tab.name },
            ),
          );
        })
        .finally(proceed);
    },
    [openFresh, proceed, put, putConsent, request, setRequest],
  );

  const accepting = recording || (request !== null && switching);

  return useMemo(
    () => ({
      ...openers,
      turnOnInstalled,
      change,
      request,
      accept,
      cancel,
      accepting,
      pendingKey,
    }),
    [accept, accepting, cancel, change, openers, pendingKey, request, turnOnInstalled],
  );
}
