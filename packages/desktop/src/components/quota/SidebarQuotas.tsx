import { memo, type ReactElement } from "react";
import { Link } from "@tanstack/react-router";
import { useAgentCatalog, type RuntimeProviderOption } from "@/api/agentRuntime";
import {
  AdaptivePopover,
  AdaptivePopoverContent,
  AdaptivePopoverTrigger,
} from "@/components/PhoneSheetMenu";
import { useSidebarCollapsed } from "@/components/SidebarContext";
import { ProviderMonoMark } from "@/components/SidebarProviderBadge";
import { useAccountQuota, useQuotaProfiles, type AccountQuotaView } from "@/hooks/useAccountQuota";
import { useHiddenQuotas } from "@/hooks/useHiddenQuotas";
import { formatExactNumber, formatPercent } from "@/lib/format-number";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { useProviderMetadata } from "@/lib/provider-icons";
import {
  hidesSomeOf,
  shownProfile,
  visibleProfiles,
  type QuotaProfile,
} from "@/lib/quota/quota-hidden";
import {
  describeQuotaWindows,
  isQuotaStale,
  tightestWindow,
  type QuotaWindowView,
} from "@/lib/quota/quota-model";
import { formatLeft, quotaWindowName } from "@/lib/quota/quota-text";
import { QUOTA_SETTINGS_ANCHOR } from "@/lib/settings-anchors";
import { cn } from "@/lib/utils";
import { availableCatalogProviders } from "@/shared/models";
import { QuotaDetails } from "./QuotaDetails";
import { QuotaStrip } from "./QuotaStrip";
import { QUOTA_TONE } from "./quota-tone";
import { useHoverPanels, type HoverPanels } from "./useHoverPanels";

/**
 * What the accounts of the installed providers have left, on one line under the
 * sidebar's links, centered: a quiet mark and a share each, the details on hover. A
 * provider that reports no limits is left out; Settings says why, and is where
 * an account is hidden from here.
 */
export const SidebarQuotas = memo(function SidebarQuotas(): ReactElement | null {
  const { t } = useUiTranslation();
  const { collapsed } = useSidebarCollapsed();
  const catalog = useAgentCatalog();
  const panels = useHoverPanels();
  const { hidden } = useHiddenQuotas();
  const installed = availableCatalogProviders(catalog.data?.providers);
  // A hidden account is never read, so wait to know which ones are.
  if (installed.length === 0 || !hidden) return null;
  return (
    <QuotaStrip label={t("quota.settings.title", "Plan limits")}>
      {installed.map((provider) => (
        <ProviderQuota
          key={provider.id}
          provider={provider}
          hidden={hidden}
          enabled={!collapsed}
          panels={panels}
        />
      ))}
    </QuotaStrip>
  );
});

interface ProviderQuotaProps {
  provider: RuntimeProviderOption;
  hidden: readonly string[];
  enabled: boolean;
  panels: HoverPanels;
}

/**
 * The selected profile's account, or the first one shown when it is hidden.
 * The service knows which profile is selected, but not which are hidden: once
 * some are, the profile is always named, so that selecting a hidden one can't
 * have it read before the change is known here.
 */
function ProviderQuota(props: ProviderQuotaProps): ReactElement | null {
  const { provider, hidden } = props;
  const hidesSome = hidesSomeOf(hidden, provider.id);
  const read = useQuotaProfiles(provider, hidesSome);
  if (!hidesSome) return <ProviderQuotaMark {...props} />;
  if (read.isLoading || read.error) return null;
  if (read.profiles.length === 0) {
    return hidden.includes(provider.id) ? null : <ProviderQuotaMark {...props} />;
  }
  const profile = shownProfile(provider.id, read, hidden);
  return profile ? <ProviderQuotaMark {...props} profile={profile} /> : null;
}

function ProviderQuotaMark({
  provider,
  profile,
  hidden,
  enabled,
  panels,
}: ProviderQuotaProps & { profile?: QuotaProfile }): ReactElement | null {
  const { t, i18n } = useUiTranslation();
  const mark = useProviderMetadata(provider.id, provider.label, "mono");
  // Without a profile the service answers for the selected one.
  const view = useAccountQuota(provider.id, profile?.id, enabled);
  const { quota } = view;
  if (quota?.unavailable) return null;
  const tightest = quota?.snapshot
    ? tightestWindow(describeQuotaWindows(quota.snapshot, view.now))
    : null;
  const level = tightest?.level;
  const title = t("quota.account.title", "{{provider}} limits", { provider: provider.label });
  const account = profile
    ? t("quota.account.title", "{{provider}} limits", {
        provider: `${provider.label} · ${profile.label}`,
      })
    : title;
  const panel = panels.panel(provider.id);
  return (
    <li className="shrink-0">
      <AdaptivePopover open={panel.open} onOpenChange={panel.onOpenChange}>
        <AdaptivePopoverTrigger asChild>
          <button
            type="button"
            data-nav-item
            data-quota-provider={provider.id}
            data-quota-level={level ?? (view.isLoading ? "loading" : "unknown")}
            aria-label={`${account}: ${accessibleReading(t, view, tightest, i18n.language)}`}
            className={cn(
              "flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground tabular-nums outline-none transition-colors phone:min-h-11 phone:px-2.5",
              "hover:bg-accent/50 hover:text-foreground focus-visible:bg-accent data-[state=open]:bg-accent/50",
              view.isLoading && "animate-pulse",
              quota && isQuotaStale(quota, view.now) && "opacity-60",
            )}
            {...panel.triggerProps}
          >
            <ProviderMonoMark
              iconSrc={mark?.iconSrc}
              scale={mark?.monoIconScale}
              className="shrink-0 opacity-70"
            />
            {!view.isLoading && (
              <span style={level && level !== "ok" ? { color: QUOTA_TONE[level] } : undefined}>
                {tightest?.leftPercent == null
                  ? "—"
                  : formatPercent(formatLeft(tightest.leftPercent) / 100, i18n.language)}
              </span>
            )}
          </button>
        </AdaptivePopoverTrigger>
        <AdaptivePopoverContent
          align="start"
          side="bottom"
          sideOffset={6}
          className="max-h-[var(--radix-popover-content-available-height)] w-80 overflow-y-auto p-3"
          aria-label={title}
          sheetTitle={title}
          sheetClassName="px-4 pb-4"
          {...panel.contentProps}
        >
          <ProviderQuotaPanel
            provider={provider}
            hidden={hidden}
            title={title}
            view={view}
            onLeave={panel.close}
          />
        </AdaptivePopoverContent>
      </AdaptivePopover>
    </li>
  );
}

function ProviderQuotaPanel({
  provider,
  hidden,
  title,
  view,
  onLeave,
}: {
  provider: RuntimeProviderOption;
  hidden: readonly string[];
  title: string;
  view: AccountQuotaView;
  onLeave: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const { profiles } = useQuotaProfiles(provider);
  const named = profiles.length > 1 ? visibleProfiles(provider.id, profiles, hidden) : [];
  return (
    <>
      {named.length > 0 ? (
        <div className="flex flex-col gap-4">
          <p className="text-xs font-semibold">{title}</p>
          {named.map((profile) => (
            <ProfileQuota key={profile.id} provider={provider.id} profile={profile} />
          ))}
        </div>
      ) : (
        <>
          <QuotaHeading title={title} plan={view.quota?.snapshot?.plan} />
          <QuotaDetails view={view} />
        </>
      )}
      <Link
        to="/settings"
        search={{ section: QUOTA_SETTINGS_ANCHOR }}
        onClick={onLeave}
        className="mt-2 flex items-center border-t border-border/70 pt-2 text-[11px] text-muted-foreground hover:text-foreground phone:min-h-11"
      >
        {t("quota.account.all", "Limits of every account")}
      </Link>
    </>
  );
}

/** One profile's account in the panel, read only once the panel opens. */
function ProfileQuota({
  provider,
  profile,
}: {
  provider: string;
  profile: QuotaProfile;
}): ReactElement {
  const view = useAccountQuota(provider, profile.id, true);
  return (
    <section data-quota-profile={profile.id}>
      <QuotaHeading title={profile.label} plan={view.quota?.snapshot?.plan} />
      <QuotaDetails view={view} />
    </section>
  );
}

function QuotaHeading({ title, plan }: { title: string; plan?: string | null }): ReactElement {
  return (
    <div className="mb-3 flex items-baseline justify-between gap-3">
      <span className="min-w-0 truncate text-xs font-semibold">{title}</span>
      {plan && <span className="shrink-0 text-[11px] text-muted-foreground">{plan}</span>}
    </div>
  );
}

function accessibleReading(
  t: UiTranslator,
  view: AccountQuotaView,
  tightest: QuotaWindowView | null,
  locale: string,
): string {
  if (view.isLoading) return t("quota.details.loading", "Reading limits");
  if (tightest?.leftPercent == null) return t("quota.account.unavailable", "unavailable");
  const reading =
    tightest.level === "reached"
      ? t("quota.account.reached", "Limit reached")
      : t("quota.details.left", "{{percent}}% left", {
          percent: formatExactNumber(formatLeft(tightest.leftPercent), locale),
        });
  return `${quotaWindowName(t, tightest.window, locale)}, ${reading}`;
}
