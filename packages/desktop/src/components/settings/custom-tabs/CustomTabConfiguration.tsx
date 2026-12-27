import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { useState } from "react";
import { keepPreviousData } from "@tanstack/react-query";
import {
  usePluginTabGetConfiguration,
  type PluginTabConfiguration,
  type PluginTabSummary,
  type Project,
} from "@/api/generated";
import { ErrorRow, LoadingRow } from "@/components/settings/SettingsStateRows";
import { apiErrorMessage } from "@/lib/api-errors";
import { CustomTabConfigFields } from "./CustomTabConfigFields";
import { isPage } from "@/hooks/usePluginPages";
import { OriginConsentDialog } from "./OriginConsentDialog";
import { SuppressingSelect } from "./SuppressingSelect";
import { useSaveConfiguration } from "./useSaveConfiguration";

const NO_VALUES: Record<string, unknown> = {};

/**
 * The form the tab's `configuration` declares: global fields once, project
 * fields for the project picked here. Each scope saves on its own, since the
 * service stores them apart (`project_id` omitted vs. given).
 */
export function CustomTabConfiguration({
  tab,
  projects,
  onSaved,
}: {
  tab: PluginTabSummary;
  projects: Project[];
  /** A dialog holding only this form closes on it. */
  onSaved?: () => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const globalFields = tab.configuration.filter((field) => field.scope === "global");
  const projectFields = tab.configuration.filter((field) => field.scope === "project");
  const [projectId, setProjectId] = useState<number | null>(
    () => tab.authoring_project_id ?? projects[0]?.id ?? null,
  );
  const params =
    projectFields.length > 0 && projectId !== null ? { project_id: projectId } : undefined;
  // Switching projects keeps the previous answer on screen, so the global
  // form (and its unsaved draft) stays mounted while the new project loads.
  const query = usePluginTabGetConfiguration(tab.id, params, {
    query: { placeholderData: keepPreviousData },
  });
  const save = useSaveConfiguration(tab);

  const loadingLabel = t("customTabs.customTabConfiguration.loadingSettings", "Loading settings…");
  if (!query.data) {
    return query.error ? (
      <ConfigLoadError error={query.error} />
    ) : (
      <LoadingRow label={loadingLabel} />
    );
  }
  const data: PluginTabConfiguration = query.data;
  // Forms are keyed on what is stored, not on when it was fetched: a refetch
  // that changed nothing (a watcher event, the other scope's save) keeps the
  // user's draft; new stored values (a save, an edit elsewhere) reset it. A
  // scope's own save also resets its form (`onSave` resolving `true`), even
  // when the masked answer is unchanged (a replaced secret).
  const globalKey = `global:${JSON.stringify(data.global)}`;
  const projectKey = `project:${projectId}:${JSON.stringify(data.project ?? null)}`;
  const globalSlot = `${tab.id}:global`;
  const projectSlot = `${tab.id}:project:${projectId}`;

  return (
    <div className="space-y-5">
      {globalFields.length > 0 ? (
        <ScopeBlock
          title={
            isPage(tab) ? null : t("customTabs.customTabConfiguration.allProjects", "All projects")
          }
        >
          <CustomTabConfigFields
            key={globalKey}
            draftSlot={{ id: globalSlot, version: globalKey }}
            fields={globalFields}
            stored={data.global}
            saving={save.of(globalSlot).saving}
            error={configurationError(save.of(globalSlot).error, t)}
            onSave={async (values) => {
              const saved = await save.run(globalSlot, null, values);
              if (saved) onSaved?.();
              return saved;
            }}
          />
        </ScopeBlock>
      ) : null}
      {projectFields.length > 0 ? (
        <ScopeBlock title={t("customTabs.customTabConfiguration.perProject", "Per project")}>
          {projects.length === 0 || projectId === null ? (
            <p className="text-xs text-muted-foreground">
              {t(
                "customTabs.customTabConfiguration.addAProjectToSetThese",
                "Add a project to set these.",
              )}
            </p>
          ) : (
            <div className="space-y-4">
              <ProjectPicker projects={projects} value={projectId} onChange={setProjectId} />
              {query.isPlaceholderData ? (
                <LoadingRow label={loadingLabel} />
              ) : (
                <CustomTabConfigFields
                  key={projectKey}
                  draftSlot={{ id: projectSlot, version: projectKey }}
                  fields={projectFields}
                  stored={data.project ?? NO_VALUES}
                  saving={save.of(projectSlot).saving}
                  error={configurationError(save.of(projectSlot).error, t)}
                  onSave={(values) => save.run(projectSlot, projectId, values)}
                />
              )}
            </div>
          )}
        </ScopeBlock>
      ) : null}
      <OriginConsentDialog name={tab.name} question={save.originQuestion} />
    </div>
  );
}

function ProjectPicker({
  projects,
  value,
  onChange,
}: {
  projects: Project[];
  value: number;
  onChange: (projectId: number) => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <SuppressingSelect
      ariaLabel={t("customTabs.customTabConfiguration.projectPickerLabel", "Project to configure")}
      value={String(value)}
      options={projects.map((project) => ({ value: String(project.id), label: project.name }))}
      onValueChange={(next) => onChange(Number(next))}
    />
  );
}

function ConfigLoadError({ error }: { error: unknown }): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <ErrorRow
      label={apiErrorMessage(
        error,
        t("customTabs.customTabConfiguration.loadError", "Could not load the tab's settings."),
      )}
    />
  );
}

function configurationError(error: { cause: unknown } | null, t: UiTranslator): string | null {
  return error
    ? apiErrorMessage(
        error.cause,
        t("customTabs.customTabConfiguration.invalidValue", "Invalid value."),
      )
    : null;
}

function ScopeBlock({ title, children }: { title: string | null; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      {title ? (
        <h5 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
          {title}
        </h5>
      ) : null}
      {children}
    </section>
  );
}
