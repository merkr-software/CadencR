import type { PluginTabSummary, Project } from "@/api/generated";
import { PluginTabIcon } from "@/components/plugin-tabs/PluginTabIcon";
import { isPage } from "@/hooks/usePluginPages";
import { useUiTranslation } from "@/lib/i18n/ui";
import { tabGlance, type ProjectOverride } from "./custom-tab-model";
import { CustomTabDetails } from "./CustomTabDetails";
import { TabBadges, TabNotices, TabWhere } from "./CustomTabGlance";
import { pluginPartLabel } from "./plugin-parts";
import { PluginCard, type Disclosure } from "./PluginCard";
import type { CustomTabEnablement } from "./useCustomTabEnablement";
import type { OpenAuthoringProject } from "./useOpenCustomTabProject";

/** What the page knows and can do about a tab or a page, wherever it is shown. */
export interface TabControls {
  projects: Project[];
  overridesFor: (tabId: string) => ReadonlyMap<number, ProjectOverride>;
  enablement: CustomTabEnablement;
  opener: OpenAuthoringProject;
}

/**
 * A plugin that is one tab or one page: what it is and where it is on at a
 * glance, the rest (permissions, availability, settings, issues) one click
 * away. An invalid one still gets its card, with the issues that stop it.
 */
export function CustomTabCard({
  tab,
  controls,
  disclosure,
}: {
  tab: PluginTabSummary;
  controls: TabControls;
  disclosure: Disclosure;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const overrides = controls.overridesFor(tab.id);
  const glance = tabGlance(tab, controls, t);
  return (
    <PluginCard
      disclosure={disclosure}
      icon={<PluginTabIcon svg={tab.icon_svg} data-testid="custom-tab-icon" />}
      name={tab.name}
      version={tab.version}
      badges={<TabBadges tab={tab} glance={glance} />}
      summary={`${pluginPartLabel(isPage(tab) ? "page" : "tab", t)} · ${tab.description || tab.id}`}
      notes={<TabNotices tab={tab} glance={glance} expanded={disclosure.expanded} />}
      trailing={<TabWhere glance={glance} />}
    >
      <CustomTabDetails
        tab={tab}
        overrides={overrides}
        controls={controls}
        paused={glance.paused}
        alone
      />
    </PluginCard>
  );
}
