import { UiTrans, useUiTranslation } from "@/lib/i18n/ui";
import { ArrowUpCircle, Ban, ShieldAlert } from "lucide-react";
import type { PluginTabSummary } from "@/api/generated";
import { PluginTabAccessBadge } from "@/components/plugin-tabs/PluginTabAccess";
import {
  backendPlatforms,
  blockedCopy,
  unavailableHere,
} from "@/components/plugin-tabs/plugin-tab-access";
import { isPage } from "@/hooks/usePluginPages";
import { cn } from "@/lib/utils";
import type { TabGlance } from "./custom-tab-model";
import { CustomTabStatusBadge } from "./CustomTabStatusBadge";

/** Whether a tab runs, and how far it reaches. */
export function TabBadges({
  tab,
  glance,
}: {
  tab: PluginTabSummary;
  glance: TabGlance;
}): React.JSX.Element {
  return (
    <>
      <CustomTabStatusBadge status={glance.status} />
      <PluginTabAccessBadge
        level={tab.access_level}
        isPage={isPage(tab)}
        permissions={tab.permissions}
      />
    </>
  );
}

/** Where a tab is on, or that it waits for the user. */
export function TabWhere({ glance }: { glance: TabGlance }): React.JSX.Element {
  const { t } = useUiTranslation();
  if (glance.paused)
    return (
      <span className="flex items-center gap-1 text-xs font-medium text-[var(--acc-orange)]">
        <ShieldAlert className="size-3.5" aria-hidden />
        {t("customTabs.card.needsConsent", "Needs consent")}
      </span>
    );
  return (
    <span
      className={cn(
        "text-xs",
        glance.off ? "text-muted-foreground" : "font-medium text-foreground",
      )}
    >
      {glance.where}
    </span>
  );
}

/** Why a tab does not run here, or what waits for a review, while it is closed. */
export function TabNotices({
  tab,
  glance,
  expanded,
}: {
  tab: PluginTabSummary;
  glance: TabGlance;
  expanded: boolean;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <>
      {glance.status === "unavailable" && tab.backend ? (
        <span className="mt-0.5 block text-xs text-muted-foreground">
          {t("customTabs.card.unavailable", "{{title}}: its backend runs on {{platforms}} only.", {
            title: unavailableHere(t),
            platforms: backendPlatforms(tab.backend, t),
          })}
        </span>
      ) : null}
      {/* The expanded details lead with the same notices and their actions. */}
      {!expanded && <CollapsedTabNotices tab={tab} blocked={glance.status === "blocked"} />}
    </>
  );
}

function CollapsedTabNotices({
  tab,
  blocked: isBlocked,
}: {
  tab: PluginTabSummary;
  blocked: boolean;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const blocked = isBlocked ? blockedCopy(t) : null;
  return (
    <>
      {blocked ? (
        <span className="mt-0.5 flex items-center gap-1 text-xs font-medium text-[var(--acc-red)]">
          <Ban className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">
            {tab.blocked_reason
              ? t("customTabs.card.blockedWithReason", "{{title}}: {{reason}}", {
                  title: blocked.title,
                  reason: tab.blocked_reason,
                })
              : blocked.title}
          </span>
        </span>
      ) : null}
      {tab.pending_update ? (
        <span className="mt-0.5 flex items-center gap-1 text-xs font-medium text-[var(--acc-orange)]">
          <ArrowUpCircle className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">
            {tab.pending_update.blocked_reason ? (
              <UiTrans
                i18nKey="customTabs.card.updateBlocked"
                defaults="Update <version/> blocked by Cadencr"
                components={{
                  version: <span className="font-mono">{tab.pending_update.version}</span>,
                }}
              />
            ) : (
              <UiTrans
                i18nKey="customTabs.card.updateReady"
                defaults="Update <version/> ready — review permissions"
                components={{
                  version: <span className="font-mono">{tab.pending_update.version}</span>,
                }}
              />
            )}
          </span>
        </span>
      ) : null}
    </>
  );
}
