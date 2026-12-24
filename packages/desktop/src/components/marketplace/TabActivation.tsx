import { useUiTranslation } from "@/lib/i18n/ui";
import { Link } from "@tanstack/react-router";
import { ArrowRight, Loader2, Power } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CustomTabConsentDialog } from "@/components/settings/custom-tabs/CustomTabConsentDialog";
import { CustomTabUpdateNotice } from "@/components/settings/custom-tabs/CustomTabUpdateNotice";
import { canTurnOn } from "@/components/settings/custom-tabs/custom-tab-model";
import { useCustomTabEnablement } from "@/components/settings/custom-tabs/useCustomTabEnablement";
import { useMarketplaceState } from "./MarketplaceContext";

/**
 * An installed tab's switch, the consent it needs, and a staged update
 * waiting for review (on its own row of the install panel's wrapping strip).
 */
export function TabActivation({
  id,
  openVariant = "default",
}: {
  id: string;
  openVariant?: "default" | "outline";
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const { tabs } = useMarketplaceState();
  const enablement = useCustomTabEnablement();
  const tab = tabs.summaries.data?.find((item) => item.id === id);
  const pending =
    enablement.pendingKey !== null || enablement.accepting || tabs.summaries.isPending;
  return (
    <>
      {tab?.page && tab.enablement.effective ? (
        <Button asChild variant={openVariant}>
          <Link to="/pages/$pluginId" params={{ pluginId: id }}>
            {t("marketplace.tabActivation.openPage", "Open page")}
            <ArrowRight aria-hidden />
          </Link>
        </Button>
      ) : null}
      <Button
        variant="outline"
        disabled={!tab || pending || (!canTurnOn(tab) && !tab.enablement.global)}
        onClick={() => tab && enablement.change(tab, null, !tab.enablement.global)}
      >
        {pending ? <Loader2 aria-hidden className="animate-spin" /> : <Power aria-hidden />}
        {tab?.enablement.global
          ? t("marketplace.tabActivation.disable", "Disable")
          : t("marketplace.tabActivation.enable", "Enable")}
      </Button>
      {tab?.enablement.global && tab.enablement.consent_required && (
        <Button variant="outline" disabled={pending} onClick={() => enablement.review(tab)}>
          {t("marketplace.tabActivation.reviewPermissions", "Review permissions")}
        </Button>
      )}
      {tab?.pending_update ? (
        <CustomTabUpdateNotice
          tab={tab}
          disabled={pending}
          onReview={() => enablement.reviewUpdate(tab)}
          className="order-last w-full"
        />
      ) : null}
      <CustomTabConsentDialog
        request={enablement.request}
        accepting={enablement.accepting}
        onAccept={enablement.accept}
        onCancel={enablement.cancel}
      />
    </>
  );
}
