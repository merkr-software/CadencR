import type { ReactNode } from "react";
import { UiTrans, useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import type { CreatedKind } from "./plugin-parts";

/** What the service is about to set up, before the user confirms. */
export function CreatedSummary({ kind }: { kind: CreatedKind }): React.JSX.Element {
  const { t } = useUiTranslation();
  const lines = summaryLines(kind, t);
  return (
    <div className="rounded-lg border border-border/60 bg-muted/30 p-3 text-xs text-muted-foreground">
      <p className="font-medium text-foreground">
        {t("customTabs.createCustomTabDialog.cadencrCreates", "Cadencr creates:")}
      </p>
      <ul className="mt-1.5 list-disc space-y-1 pl-4">
        <li>{lines.folder}</li>
        <li>{lines.project}</li>
        <li>{lines.result}</li>
      </ul>
    </div>
  );
}

const TABS_FOLDER = { path: <span className="font-mono">plugins/tabs</span> };
const BUNDLES_FOLDER = { path: <span className="font-mono">plugins/bundles</span> };

function summaryLines(
  kind: CreatedKind,
  t: UiTranslator,
): Record<"folder" | "project" | "result", ReactNode> {
  switch (kind) {
    case "tab":
      return {
        folder: (
          <UiTrans
            i18nKey="customTabs.createCustomTabDialog.starterFolder"
            defaults="a starter tab (Vite, React and the Cadencr tab kit) in its own Git folder under the <path/> folder of Cadencr's app data;"
            components={TABS_FOLDER}
          />
        ),
        project: t(
          "customTabs.createCustomTabDialog.aProjectForItWithAnAgent",
          "a project for it with an agent conversation, ready to build the tab;",
        ),
        result: t(
          "customTabs.createCustomTabDialog.theTabSwitchedOnInThatProject",
          "the tab, switched on in that project so you see it change as it is built.",
        ),
      };
    case "page":
      return {
        folder: (
          <UiTrans
            i18nKey="customPages.create.starterFolder"
            defaults="a starter page (Vite, React and the Cadencr tab kit) in its own Git folder under the <path/> folder of Cadencr's app data;"
            components={TABS_FOLDER}
          />
        ),
        project: t(
          "customPages.create.project",
          "a project for it with an agent conversation, ready to build the page;",
        ),
        result: t(
          "customPages.create.sidebarEntry",
          "its entry in the sidebar, switched on so you see it change as it is built.",
        ),
      };
    case "plugin":
      return {
        folder: (
          <UiTrans
            i18nKey="customPlugins.create.starterFolder"
            defaults="one Git folder for the whole plugin, with a starter for each part, under the <path/> folder of Cadencr's app data;"
            components={BUNDLES_FOLDER}
          />
        ),
        project: t(
          "customPlugins.create.project",
          "a project for it with an agent conversation, ready to build the parts;",
        ),
        result: t(
          "customPlugins.create.result",
          "every part, in use here as it is built. An agent provider answers once it is built and Cadencr has restarted.",
        ),
      };
  }
}
