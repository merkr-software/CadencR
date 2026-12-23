import type { ReactElement } from "react";

import { CustomTabConfiguration } from "@/components/settings/custom-tabs/CustomTabConfiguration";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { PluginPageSummary } from "@/hooks/usePluginPages";
import { useUiTranslation } from "@/lib/i18n/ui";
import { setPluginPageSettingsOpen } from "@/lib/plugin-pages/page-store";

/** The page's settings over the page: the form Settings → Custom tabs shows for it. */
export function PluginPageSettingsDialog({
  summary,
}: {
  summary: PluginPageSummary;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <Dialog open onOpenChange={(next) => !next && setPluginPageSettingsOpen(null)}>
      <DialogContent className="gap-0 p-0 sm:max-w-lg">
        <DialogHeader className="border-b border-border px-6 py-4">
          <DialogTitle className="text-base font-semibold">
            {t("customPages.settings.title", "{{name}} settings", { name: summary.name })}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {t(
              "customPages.settings.description",
              "Cadencr keeps secrets on this computer and never shows them to the page.",
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[calc(var(--app-vh)*0.6)] overflow-y-auto px-6 py-5">
          {summary.configuration.length > 0 ? (
            <CustomTabConfiguration
              tab={summary}
              projects={NO_PROJECTS}
              onSaved={() => setPluginPageSettingsOpen(null)}
            />
          ) : (
            <p className="text-xs text-muted-foreground">
              {t("customPages.settings.none", "This page has no settings.")}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** A page's settings are never per project. */
const NO_PROJECTS: never[] = [];
