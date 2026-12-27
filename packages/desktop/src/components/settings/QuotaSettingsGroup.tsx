import { useState, type ReactElement } from "react";
import { useAgentCatalog, type RuntimeProviderOption } from "@/api/agentRuntime";
import { QuotaDetails } from "@/components/quota/QuotaDetails";
import { Skeleton } from "@/components/ui/skeleton";
import { useAccountQuota, useQuotaProfiles } from "@/hooks/useAccountQuota";
import { useHiddenQuotas } from "@/hooks/useHiddenQuotas";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { ProviderIcon } from "@/lib/provider-icons";
import { quotaAccountId, type QuotaProfile } from "@/lib/quota/quota-hidden";
import { QUOTA_SETTINGS_ANCHOR } from "@/lib/settings-anchors";
import { cn } from "@/lib/utils";
import { availableCatalogProviders } from "@/shared/models";
import { SavingSwitch } from "./SavingSwitch";
import { SettingsGroup } from "./SettingsGroup";

/** The limits of every account: one per profile of each provider in use. */
export function QuotaSettingsGroup(): ReactElement {
  const { t } = useUiTranslation();
  const catalog = useAgentCatalog();
  const { hidden, error: hiddenError } = useHiddenQuotas();
  const providers = availableCatalogProviders(catalog.data?.providers);
  return (
    <SettingsGroup
      id={QUOTA_SETTINGS_ANCHOR}
      title={t("quota.settings.title", "Plan limits")}
      description={t(
        "quota.settings.accounts",
        "What each account has left, as its provider reports it. A limit is shared by every conversation on that account. Turn an account off to hide it from the sidebar.",
      )}
    >
      {(catalog.isLoading || (!hidden && !hiddenError)) && <Skeleton className="m-5 h-10" />}
      {catalog.error && (
        <QuotaSettingsError
          text={t("quota.settings.catalogFailed", "Couldn't list the providers.")}
          error={catalog.error}
        />
      )}
      {hiddenError != null && (
        <QuotaSettingsError
          text={t("quota.settings.hiddenFailed", "Couldn't read which accounts are hidden.")}
          error={hiddenError}
        />
      )}
      {catalog.data && providers.length === 0 && (
        <p className="px-5 py-4 text-xs text-muted-foreground">
          {t("quota.settings.none", "No provider is available on this machine.")}
        </p>
      )}
      {/* A hidden account is never read, so wait to know which ones are. */}
      {hidden &&
        providers.map((provider, index) => (
          <ProviderQuotas
            key={provider.id}
            provider={provider}
            hidden={hidden}
            divided={index > 0 || hiddenError != null}
          />
        ))}
    </SettingsGroup>
  );
}

function QuotaSettingsError({
  text,
  error,
  divided = false,
}: {
  text: string;
  error: unknown;
  divided?: boolean;
}): ReactElement {
  return (
    <p
      role="alert"
      className={cn("px-5 py-4 text-xs text-destructive", divided && "border-t border-border")}
    >
      {text} {apiErrorMessage(error, "")}
    </p>
  );
}

function ProviderQuotas({
  provider,
  hidden,
  divided,
}: {
  provider: RuntimeProviderOption;
  hidden: readonly string[];
  divided: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const { profiles, isLoading, error } = useQuotaProfiles(provider);
  if (isLoading) return <Skeleton className="m-5 h-10" />;
  if (error) {
    return (
      <QuotaSettingsError
        text={t("quota.settings.profilesFailed", "Couldn't list the profiles of {{provider}}.", {
          provider: provider.label,
        })}
        error={error}
        divided={divided}
      />
    );
  }
  if (profiles.length === 0) {
    return <AccountQuotaRow provider={provider} hidden={hidden} divided={divided} />;
  }
  return (
    <>
      {profiles.map((profile, index) => (
        <AccountQuotaRow
          key={profile.id}
          provider={provider}
          profile={profile}
          named={profiles.length > 1}
          hidden={hidden}
          divided={divided || index > 0}
        />
      ))}
    </>
  );
}

function AccountQuotaRow({
  provider,
  profile,
  named = false,
  hidden,
  divided,
}: {
  provider: RuntimeProviderOption;
  profile?: QuotaProfile;
  /** Say which profile this is: the provider has others. */
  named?: boolean;
  hidden: readonly string[];
  divided: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const account = quotaAccountId(provider.id, profile?.id);
  const isHidden = hidden.includes(account);
  // A lone profile is the selected one, which the sidebar asks for unnamed.
  const view = useAccountQuota(provider.id, named ? profile?.id : undefined, !isHidden);
  const label = named ? profile?.label : undefined;
  const plan = isHidden ? undefined : view.quota?.snapshot?.plan;
  const detail = [label, plan].filter(Boolean).join(" · ");
  return (
    <div
      data-quota-account={account}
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
        {isHidden ? (
          <p className="text-xs leading-5 text-muted-foreground">
            {t("quota.settings.hidden", "Hidden from the sidebar.")}
          </p>
        ) : (
          <QuotaDetails view={view} />
        )}
      </div>
      {isHidden || !view.quota?.unavailable ? (
        <QuotaVisibilitySwitch
          account={account}
          label={[provider.label, label].filter(Boolean).join(" · ")}
          shown={!isHidden}
        />
      ) : (
        // Without limits, it is not in the sidebar to begin with. Keeps the columns aligned.
        <span aria-hidden className="w-8 shrink-0" />
      )}
    </div>
  );
}

function QuotaVisibilitySwitch({
  account,
  label,
  shown,
}: {
  account: string;
  label: string;
  shown: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const { error, setHidden } = useHiddenQuotas();
  const [saving, setSaving] = useState(false);
  const change = async (show: boolean): Promise<void> => {
    setSaving(true);
    // A failed write has already said so, and leaves the switch as it was.
    await setHidden(account, !show);
    setSaving(false);
  };
  return (
    <SavingSwitch
      checked={shown}
      onCheckedChange={(show) => void change(show)}
      disabled={error != null}
      saving={saving}
      ariaLabel={t("quota.settings.show", "Show the limits of {{account}}", { account: label })}
    />
  );
}
