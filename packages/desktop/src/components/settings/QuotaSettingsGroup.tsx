import type { ReactElement } from "react";
import { useAgentCatalog, type RuntimeProviderOption } from "@/api/agentRuntime";
import { QuotaDetails } from "@/components/quota/QuotaDetails";
import { Skeleton } from "@/components/ui/skeleton";
import { useAccountQuota, useQuotaProfiles } from "@/hooks/useAccountQuota";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { ProviderIcon } from "@/lib/provider-icons";
import { QUOTA_SETTINGS_ANCHOR } from "@/lib/settings-anchors";
import { cn } from "@/lib/utils";
import { availableCatalogProviders } from "@/shared/models";
import { SettingsGroup } from "./SettingsGroup";

/** The limits of every account: one per profile of each provider in use. */
export function QuotaSettingsGroup(): ReactElement {
  const { t } = useUiTranslation();
  const catalog = useAgentCatalog();
  const providers = availableCatalogProviders(catalog.data?.providers);
  return (
    <SettingsGroup
      id={QUOTA_SETTINGS_ANCHOR}
      title={t("quota.settings.title", "Plan limits")}
      description={t(
        "quota.settings.description",
        "What each account has left, as its provider reports it. A limit is shared by every conversation on that account.",
      )}
    >
      {catalog.isLoading && <Skeleton className="m-5 h-10" />}
      {catalog.error && (
        <p role="alert" className="px-5 py-4 text-xs text-destructive">
          {apiErrorMessage(
            catalog.error,
            t("quota.settings.catalogFailed", "Couldn't list the providers."),
          )}
        </p>
      )}
      {catalog.data && providers.length === 0 && (
        <p className="px-5 py-4 text-xs text-muted-foreground">
          {t("quota.settings.none", "No provider is available on this machine.")}
        </p>
      )}
      {providers.map((provider, index) => (
        <ProviderQuotas key={provider.id} provider={provider} divided={index > 0} />
      ))}
    </SettingsGroup>
  );
}

function ProviderQuotas({
  provider,
  divided,
}: {
  provider: RuntimeProviderOption;
  divided: boolean;
}): ReactElement {
  const named = useQuotaProfiles(provider);
  if (named.length === 0) return <AccountQuotaRow provider={provider} divided={divided} />;
  return (
    <>
      {named.map((profile, index) => (
        <AccountQuotaRow
          key={profile.id}
          provider={provider}
          profile={profile}
          divided={divided || index > 0}
        />
      ))}
    </>
  );
}

function AccountQuotaRow({
  provider,
  profile,
  divided,
}: {
  provider: RuntimeProviderOption;
  profile?: { id: string; label: string };
  divided: boolean;
}): ReactElement {
  const view = useAccountQuota(provider.id, profile?.id, true);
  const detail = [profile?.label, view.quota?.snapshot?.plan].filter(Boolean).join(" · ");
  return (
    <div
      data-quota-account={provider.id}
      className={cn(
        "flex flex-wrap items-start gap-x-6 gap-y-3 px-5 py-4",
        divided && "border-t border-border",
      )}
    >
      <div className="flex min-w-40 flex-1 items-center gap-2.5">
        <ProviderIcon providerId={provider.id} alt="" className="size-4 shrink-0 rounded-sm" />
        <div className="min-w-0">
          <div className="text-sm leading-tight font-medium">{provider.label}</div>
          {detail && <p className="mt-0.5 truncate text-xs text-muted-foreground">{detail}</p>}
        </div>
      </div>
      <div className="min-w-[min(18rem,100%)] flex-[2]">
        <QuotaDetails view={view} />
      </div>
    </div>
  );
}
