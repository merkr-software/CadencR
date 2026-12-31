import type { ReactNode } from "react";
import { CheckIcon, XIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { PHONE_SHEET_ROW_CLASS, PhoneSheetContent } from "@/components/PhoneSheet";
import type { TabKind } from "@/stores/feature-layout-schema";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";

import { FeatureTabIcon } from "./FeatureTabIcon";
import { phoneTabLabel } from "./phone-tab-bar";
import type { FeatureTabs } from "./types";

interface PhoneTabMoreSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tabIds: readonly TabKind[];
  tabs: FeatureTabs;
  activeTabId: TabKind | null;
  onActivateTab: (tab: TabKind) => void;
  onCloseTab: (tab: TabKind) => void;
}

/**
 * The tab bar's More: every tab without a slot in the bar, one 44px row
 * each, with the strip's badge and, for a custom tab, the strip's close.
 */
export function PhoneTabMoreSheet({
  open,
  onOpenChange,
  tabIds,
  tabs,
  activeTabId,
  onActivateTab,
  onCloseTab,
}: PhoneTabMoreSheetProps): ReactNode {
  const { t } = useUiTranslation();
  // A finger never sees the tooltip that says it on a wider screen.
  const disabledReason = tabIds.map((tab) => tabs[tab]?.disabledReason).find(Boolean);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <PhoneSheetContent>
        <div className="px-4 pt-4 pb-2">
          <DialogTitle className="text-base">{t("phone.tabs.moreTitle", "More tabs")}</DialogTitle>
          <DialogDescription className="sr-only">
            {t("phone.tabs.moreDescription", "Open a tab that has no place in the tab bar.")}
          </DialogDescription>
        </div>
        {disabledReason && (
          <p className="px-4 pb-2 text-sm text-muted-foreground">{disabledReason}</p>
        )}
        <ul className="flex flex-col overflow-y-auto px-2 pb-3">
          {tabIds.map((tab) => {
            const def = tabs[tab];
            if (!def) return null;
            const label = phoneTabLabel(tab, def, t);
            const active = tab === activeTabId;
            return (
              <li key={tab} className="flex items-center gap-1">
                <button
                  type="button"
                  aria-current={active ? "page" : undefined}
                  disabled={def.disabledReason !== undefined}
                  className={cn(
                    PHONE_SHEET_ROW_CLASS,
                    "flex-1 disabled:opacity-50",
                    active && "text-primary",
                  )}
                  onClick={() => {
                    onOpenChange(false);
                    onActivateTab(tab);
                  }}
                >
                  <FeatureTabIcon def={def} className="size-5" />
                  <span className="min-w-0 truncate">{label}</span>
                  {def.badge}
                  {active && <CheckIcon aria-hidden className="ml-auto size-4 shrink-0" />}
                </button>
                {def.closable && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-11 text-muted-foreground"
                    aria-label={t(
                      "workspace.tools.paneTabTriggers.closeNamedTab",
                      "Close {{name}}",
                      {
                        name: label,
                      },
                    )}
                    onClick={() => onCloseTab(tab)}
                  >
                    <XIcon />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </PhoneSheetContent>
    </Dialog>
  );
}
