import { useCallback, useMemo, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "@/lib/toast";
import {
  setFeatureSetting,
  usePluginBundleCreate,
  usePluginTabAuthoring,
  type CreatePluginBundleRequest,
} from "@/api/generated";
import { useTheme } from "@/hooks/useTheme";
import { apiErrorCode, apiErrorMessage, toastError } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import type { ThemeDefinition } from "@/lib/themes";
import { copiedTheme } from "@/lib/themes/copy";
import {
  LAYOUT_STATE_KEY,
  pluginTabKind,
  serializeCurrentLayoutState,
} from "@/stores/feature-layout-schema";
import {
  defaultLayoutState,
  useFeatureLayoutStore,
  withTabAdded,
} from "@/stores/feature-layout-store";
import { createdKind, type CreatedKind, type PluginPart } from "./plugin-parts";
import { refreshCustomTabLists } from "./refresh-lists";
import { goToCustomTabWorkspace, type AuthoringWorkspace } from "./useOpenCustomTabProject";

interface CreateRequest {
  name: string;
  description: string;
  /** What it starts with: at least one. */
  parts: ReadonlySet<PluginPart>;
}

export interface CreatePlugin {
  create: (request: CreateRequest) => void;
  /** Until the new tab's placement is saved too. */
  busy: boolean;
  error: { cause: unknown } | null;
}

/** What was created: where to go, and the tab to show beside the agent. */
interface Created extends AuthoringWorkspace {
  tabId: string | null;
}

/** The folder exists and its setup stopped on the way: its card finishes it. */
const SETUP_FAILED: ReadonlySet<string> = new Set([
  "PLUGIN_TAB_PROJECT_SETUP_FAILED",
  "PLUGIN_BUNDLE_SETUP_FAILED",
]);

/**
 * Create a plugin, then land in its conversation, next to an agent ready to
 * build it.
 */
export function useCreatePlugin(onClose: () => void): CreatePlugin {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { theme } = useTheme();
  const { mutateAsync: createTab } = usePluginTabAuthoring();
  const { mutateAsync: createBundle } = usePluginBundleCreate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<CreatePlugin["error"]>(null);

  const send = useCallback(
    async (request: CreateRequest): Promise<Created> => {
      const { name, parts } = request;
      const kind = createdKind(parts);
      const description = request.description.trim() || undefined;
      if (kind === "plugin") {
        const data = pluginRequest(name, description, parts, theme);
        const opened = await createBundle({ data });
        return { ...opened, tabId: opened.tab_id ?? null };
      }
      const page = kind === "page" || undefined;
      const opened = await createTab({ data: { name, description, page } });
      return { ...opened, tabId: page ? null : opened.plugin_id };
    },
    [createBundle, createTab, theme],
  );

  const create = useCallback(
    (request: CreateRequest): void => {
      setError(null);
      setBusy(true);
      send(request)
        .then(async (created) => {
          if (created.tabId) await seedStarterLayout(created.feature_id, created.tabId);
          onClose();
          reportCreated(createdKind(request.parts));
          goToCustomTabWorkspace(navigate, queryClient, created);
        })
        .catch((cause: unknown) => {
          setBusy(false);
          if (!SETUP_FAILED.has(apiErrorCode(cause) ?? "")) {
            setError({ cause });
            return;
          }
          onClose();
          reportSetupError(cause, queryClient);
        });
    },
    [navigate, onClose, queryClient, send],
  );

  return useMemo(() => ({ create, busy, error }), [busy, create, error]);
}

function pluginRequest(
  name: string,
  description: string | undefined,
  parts: ReadonlySet<PluginPart>,
  theme: ThemeDefinition,
): CreatePluginBundleRequest {
  return {
    name,
    description,
    tab: parts.has("tab"),
    page: parts.has("page"),
    provider: parts.has("provider"),
    // The service names it after the plugin.
    theme: parts.has("theme") ? copiedTheme(theme, name) : undefined,
  };
}

/**
 * A brand-new conversation has no saved layout yet: seed it with the tab
 * (behind the agent) so the author sees it come alive as it is built. The
 * persistence hook takes the layout it first sees as already saved, so the
 * layout is saved first and only reaches the store once the backend has it;
 * a failed save leaves the conversation on its saved layout, without the tab.
 */
async function seedStarterLayout(featureId: number, tabId: string): Promise<void> {
  const tab = pluginTabKind(tabId);
  const current = useFeatureLayoutStore.getState().features[featureId];
  const layout = withTabAdded(current ?? defaultLayoutState(), tab, { activate: false });
  try {
    await setFeatureSetting(featureId, {
      key: LAYOUT_STATE_KEY,
      value: serializeCurrentLayoutState(layout),
    });
  } catch (error: unknown) {
    toast.error(
      translateUi(
        "customTabs.createCustomTabDialog.placementError",
        "Could not save the new tab's placement: {{error}}",
        { error: apiErrorMessage(error, translateUi("common.unknownError", "Unknown error")) },
      ),
    );
    return;
  }
  useFeatureLayoutStore.getState().addTab(featureId, tab, { activate: false });
}

export function createErrorMessage(cause: unknown): string {
  return apiErrorMessage(
    cause,
    translateUi("customPlugins.create.createError", "Could not create the plugin"),
  );
}

function reportSetupError(cause: unknown, queryClient: QueryClient): void {
  toast.error(createErrorMessage(cause), {
    description: translateUi(
      "customPlugins.create.retrySetupHint",
      "Finish its setup from the plugin's card in Settings → Plugins.",
    ),
  });
  refreshCustomTabLists(queryClient).catch((error: unknown) =>
    toastError(error, translateUi("customTabs.refreshError", "Could not refresh the custom tabs")),
  );
}

function reportCreated(kind: CreatedKind): void {
  toast.success(translateUi("customPlugins.create.created", "Plugin created"), {
    description: createdHint(kind),
  });
}

function createdHint(kind: CreatedKind): string {
  switch (kind) {
    case "tab":
      return translateUi(
        "customTabs.createCustomTabDialog.createdDescription",
        "Tell the agent what the tab should show. It builds the tab with you.",
      );
    case "page":
      return translateUi(
        "customPages.create.createdDescription",
        "It is in the sidebar. Tell the agent what it should show.",
      );
    case "plugin":
      return translateUi(
        "customPlugins.create.createdDescription",
        "Tell the agent what each part should do. Settings → Plugins says what each one still needs.",
      );
  }
}
