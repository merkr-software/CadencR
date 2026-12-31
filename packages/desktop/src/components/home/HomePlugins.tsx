import type { ReactElement } from "react";
import { PluginIndicatorList } from "@/components/row-details/RowDetailsPlugin";
import { formatAgo } from "@/lib/date-utils";
import { mostUrgentFirst } from "@/lib/plugin-tabs/indicator-view";
import { useFeatureIndicators } from "@/lib/plugin-tabs/indicators";
import { cn } from "@/lib/utils";
import {
  HOME_INDENT_CLASS,
  HOME_META_CLASS,
  HOME_ROW_CLASS,
  HOME_ROW_INDENT_CLASS,
} from "./home-row";
import { HomeSection, type HomeSectionProps } from "./HomeSection";

/** What each plugin's tab says of the conversation, the most urgent first. */
export function HomePlugins({ conversation, navigation }: HomeSectionProps): ReactElement {
  const plugins = useFeatureIndicators(conversation.featureId, true);
  return (
    <HomeSection id="plugins" count={plugins.length > 1 ? plugins.length : undefined}>
      <ul className="flex flex-col gap-1">
        {mostUrgentFirst(plugins).map((plugin) => (
          <li key={plugin.pluginId}>
            <button
              type="button"
              onClick={() => navigation.openTab(`plugin:${plugin.pluginId}`)}
              className={cn(HOME_ROW_CLASS, HOME_ROW_INDENT_CLASS)}
            >
              <span className="min-w-0 flex-1 truncate font-medium">{plugin.name}</span>
              <span className={cn("shrink-0", HOME_META_CLASS)}>{formatAgo(plugin.updatedAt)}</span>
            </button>
            <div className={cn(HOME_INDENT_CLASS, "pb-1 text-xs")}>
              <PluginIndicatorList plugin={plugin} />
            </div>
          </li>
        ))}
      </ul>
    </HomeSection>
  );
}
