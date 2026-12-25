import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Blocks, Plus, Puzzle } from "lucide-react";
import { useListThemes, usePluginBundleList, type PluginBundleSummary } from "@/api/generated";
import { SettingsGroup } from "@/components/settings/SettingsGroup";
import { ErrorRow, LoadingRow } from "@/components/settings/SettingsStateRows";
import { Button } from "@/components/ui/button";
import { useMarketplaceListings } from "@/hooks/useMarketplaceListings";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { SETTINGS_ANCHORS } from "../settings-anchor-ids";
import { SettingsPageSection } from "../SettingsPageSection";
import { CreatePluginDialog } from "./CreatePluginDialog";
import { PLUGINS_SECTION_ID } from "./custom-tab-model";
import { CustomTabConsentDialog } from "./CustomTabConsentDialog";
import { CustomTabReplacements } from "./CustomTabReplacements";
import { KeptDraftsProvider } from "./kept-drafts";
import { installedEntries, localEntries } from "./plugin-entries";
import type { PluginPageControls } from "./PluginEntryCard";
import { PluginList } from "./PluginList";
import { useCustomTabEnablement } from "./useCustomTabEnablement";
import { useCustomTabsData, type CustomTabsData } from "./useCustomTabsData";
import { useOpenCustomTabProject, useOpenPluginBundleProject } from "./useOpenCustomTabProject";

/**
 * Settings → Plugins: one card per plugin, built here or installed, with what
 * its tabs and pages may do and where they are on.
 *
 * URL contract: `/settings?section=plugins` opens it; `&action=create` also
 * opens the create dialog, and the param is then dropped so a reload or Back
 * does not open it again.
 */
export function PluginsSection(): React.JSX.Element {
  const { t } = useUiTranslation();
  const data = useCustomTabsData();
  const enablement = useCustomTabEnablement();
  const opener = useOpenCustomTabProject();
  const pluginOpener = useOpenPluginBundleProject();
  const [creating, setCreating] = useCreateFromUrl();
  const { projects, overridesFor } = data;
  const controls = useMemo<PluginPageControls>(
    () => ({ projects, overridesFor, enablement, opener, pluginOpener }),
    [enablement, opener, overridesFor, pluginOpener, projects],
  );

  return (
    <SettingsPageSection pageId="plugins">
      {data.projectsError ? (
        <ErrorRow
          label={t(
            "customTabs.customTabsSection.projectsError",
            "Per-project choices could not be loaded, so the projects shown below may be wrong: {{error}}",
            {
              error: apiErrorMessage(data.projectsError, t("common.unknownError", "Unknown error")),
            },
          )}
        />
      ) : null}
      <KeptDraftsProvider>
        <LocalPlugins data={data} controls={controls} onCreate={() => setCreating(true)} />
        <InstalledPlugins data={data} controls={controls} />
      </KeptDraftsProvider>
      <CustomTabReplacements data={data} />
      {creating ? <CreatePluginDialog onClose={() => setCreating(false)} /> : null}
      <CustomTabConsentDialog
        request={enablement.request}
        accepting={enablement.accepting}
        onAccept={enablement.accept}
        onCancel={enablement.cancel}
      />
    </SettingsPageSection>
  );
}

const NO_BUNDLES: PluginBundleSummary[] = [];

function LocalPlugins({
  data: { tabs, projects, isLoading, error },
  controls,
  onCreate,
}: {
  data: CustomTabsData;
  controls: PluginPageControls;
  onCreate: () => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const bundles = usePluginBundleList();
  const themes = useListThemes({
    query: { notifyOnChangeProps: ["data", "error", "isLoading"] },
  });
  const entries = useMemo(
    () =>
      localEntries({
        tabs,
        bundles: bundles.data ?? NO_BUNDLES,
        themes: themes.data ?? [],
        projects,
      }),
    [bundles.data, projects, tabs, themes.data],
  );
  const failed = error ?? bundles.error ?? themes.error;
  const loading = isLoading || bundles.isLoading || themes.isLoading;
  const empty = !loading && !failed && entries.length === 0;
  const create = (
    <Button size="sm" className="gap-1.5" onClick={onCreate}>
      <Plus className="size-3.5" aria-hidden />
      {t("customPlugins.create.title", "Create plugin")}
    </Button>
  );
  return (
    <SettingsGroup
      bare
      title={t("customPlugins.section.local", "Made here")}
      description={t(
        "customPlugins.section.localDescription",
        "What you build on this computer, each with its own project.",
      )}
      // The empty state carries its own button.
      action={empty ? undefined : create}
    >
      {failed ? (
        <ErrorRow
          label={apiErrorMessage(
            failed,
            t("customPlugins.section.loadError", "Could not load the plugins made here."),
          )}
        />
      ) : null}
      {loading ? (
        <LoadingRow label={t("customPlugins.section.loading", "Loading plugins…")} />
      ) : empty ? (
        <NoLocalPlugins create={create} />
      ) : (
        <PluginList entries={entries} controls={controls} />
      )}
    </SettingsGroup>
  );
}

function NoLocalPlugins({ create }: { create: React.JSX.Element }): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border px-6 py-10 text-center">
      <span className="mb-1 grid size-10 place-items-center rounded-md border border-border bg-card text-muted-foreground">
        <Puzzle className="size-5" aria-hidden />
      </span>
      <h4 className="text-sm font-semibold text-foreground">
        {t("customPlugins.section.empty", "No plugin made here yet")}
      </h4>
      <p className="max-w-sm text-xs leading-relaxed text-pretty text-muted-foreground">
        {t(
          "customPlugins.section.emptyDescription",
          "Add what you keep wishing Cadencr had: a tab beside your conversations, a page in the sidebar, another coding agent, a theme. Cadencr sets up a working starter and an agent to build it with you.",
        )}
      </p>
      <div className="mt-2">{create}</div>
    </div>
  );
}

function InstalledPlugins({
  data: { tabs, isLoading, error: tabsError },
  controls,
}: {
  data: CustomTabsData;
  controls: PluginPageControls;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const navigate = useNavigate();
  const marketplace = useMarketplaceListings(tabs);
  const { listings } = marketplace;
  const loading = isLoading || marketplace.loading;
  const error = tabsError ?? marketplace.error;
  const entries = useMemo(() => installedEntries(tabs, listings), [listings, tabs]);
  return (
    <SettingsGroup
      bare
      id={SETTINGS_ANCHORS.installedPlugins}
      title={t("customPlugins.section.installed", "Installed")}
      description={t(
        "customPlugins.section.installedDescription",
        "From the Marketplace, where you update and remove them.",
      )}
      action={
        <Button
          size="sm"
          variant="outline"
          className="gap-1.5"
          onClick={() => void navigate({ to: "/marketplace" })}
        >
          <Blocks className="size-3.5" aria-hidden />
          {t("customPlugins.section.openMarketplace", "Open Marketplace")}
        </Button>
      }
    >
      {error ? (
        <ErrorRow
          label={apiErrorMessage(
            error,
            t("customPlugins.section.installedError", "Some installed plugins could not be read."),
          )}
        />
      ) : null}
      {loading ? (
        <LoadingRow label={t("customPlugins.section.loading", "Loading plugins…")} />
      ) : entries.length > 0 ? (
        <>
          {marketplace.catalogUnread ? (
            <p className="text-xs text-muted-foreground">
              {t(
                "customPlugins.section.catalogUnread",
                "The Marketplace catalog could not be read, so the parts of a plugin may be listed separately.",
              )}
            </p>
          ) : null}
          <PluginList entries={entries} controls={controls} />
        </>
      ) : error ? null : (
        <p className="rounded-lg border border-dashed border-border px-4 py-3 text-xs text-muted-foreground">
          {t("customPlugins.section.noneInstalled", "Nothing installed yet.")}
        </p>
      )}
    </SettingsGroup>
  );
}

/** `action=create` in the URL opens the dialog once, then leaves the URL. */
function useCreateFromUrl(): [boolean, (open: boolean) => void] {
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  // The settings route validates `action` (`parseSettingsSearch`).
  const requested = useSearch({ strict: false, select: (search) => search.action === "create" });
  const setOpen = useCallback((open: boolean) => setCreating(open), []);

  useEffect(() => {
    if (!requested) return;
    setCreating(true);
    void navigate({
      to: "/settings",
      search: { section: PLUGINS_SECTION_ID },
      replace: true,
    });
  }, [navigate, requested]);

  return [creating, setOpen];
}
