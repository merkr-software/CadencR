import { memo, type ReactElement } from "react";
import { Link } from "@tanstack/react-router";
import { Gauge } from "lucide-react";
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
import { useSidebarLimit, type SidebarLimitChoice } from "@/hooks/useSidebarLimit";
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
  shownWindow,
  type QuotaWindowView,
  type ShownWindow,
} from "@/lib/quota/quota-model";
import { quotaPace } from "@/lib/quota/quota-pace";
import { formatLeft, quotaWindowLabel } from "@/lib/quota/quota-text";
import { QUOTA_SETTINGS_ANCHOR } from "@/lib/settings-anchors";
import { cn } from "@/lib/utils";
import { availableCatalogProviders } from "@/shared/models";
import { useGuideMoment } from "@/lib/guides/useGuideMoment";
import { QuotaDetails } from "./QuotaDetails";
import { QuotaStrip } from "./QuotaStrip";
import { SidebarLimitPicker } from "./SidebarLimitPicker";
import { QUOTA_TONE } from "./quota-tone";
import { useHoverPanels, type HoverPanels } from "./useHoverPanels";

/**
 * What the accounts of the installed providers have left, on one line above
 * the sidebar's Settings row, centered: a quiet mark and a share each, the details on hover. A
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
  const choice = useSidebarLimit(provider.id);
  const { quota } = view;
  if (quota?.unavailable) return null;
  const reading = shownWindow(
    quota?.snapshot ? describeQuotaWindows(quota.snapshot, view.now) : [],
    choice.chosen,
  );
  const level = reading.shown?.level;
  // Once another limit stops the work, how fast this one goes no longer matters.
  const isFast =
    reading.shown != null && !reading.blocked && quotaPace(reading.shown, view)?.state === "fast";
  const isLoading = view.isLoading || choice.isLoading;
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
            data-quota-level={isLoading ? "loading" : (level ?? "unknown")}
            aria-label={`${account}: ${
              isLoading
                ? t("quota.details.loading", "Reading limits")
                : accessibleReading(t, reading, isFast, i18n.language)
            }`}
            className={cn(
              "flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground tabular-nums outline-none transition-colors phone:min-h-11 phone:px-2.5",
              "hover:bg-accent/50 hover:text-foreground focus-visible:bg-accent data-[state=open]:bg-accent/50",
              isLoading && "animate-pulse",
              quota && isQuotaStale(quota, view.now) && "opacity-60",
            )}
            {...panel.triggerProps}
          >
            <ProviderMonoMark
              iconSrc={mark?.iconSrc}
              scale={mark?.monoIconScale}
              className="shrink-0 opacity-70"
            />
            {!isLoading && <QuotaFigure {...reading} isFast={isFast} />}
          </button>
        </AdaptivePopoverTrigger>
        <AdaptivePopoverContent
          align="start"
          side="top"
          sideOffset={6}
          // The toasts stack where it opens: over Sonner's own 999999999.
          className="z-[1000000000] max-h-[var(--radix-popover-content-available-height)] w-80 overflow-y-auto p-3"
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
            choice={choice}
            onLeave={panel.close}
          />
        </AdaptivePopoverContent>
      </AdaptivePopover>
    </li>
  );
}

/**
 * The share left, then a red dot when another limit on the same models is
 * reached, or a gauge when this one is used too fast to last until its reset.
 */
function QuotaFigure({ shown, blocked, isFast }: ShownWindow & { isFast: boolean }): ReactElement {
  const { i18n } = useUiTranslation();
  const level = shown?.level;
  useGuideMoment("usage-limits", level !== undefined);
  return (
    <>
      <span style={level && level !== "ok" ? { color: QUOTA_TONE[level] } : undefined}>
        {shown?.leftPercent == null
          ? "—"
          : formatPercent(formatLeft(shown.leftPercent) / 100, i18n.language)}
      </span>
      {blocked && (
        <span
          aria-hidden
          data-quota-blocked={blocked.window.id}
          className="size-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: QUOTA_TONE.reached }}
        />
      )}
      {isFast && <Gauge aria-hidden data-quota-fast className="size-3 shrink-0" />}
    </>
  );
}

function ProviderQuotaPanel({
  provider,
  hidden,
  title,
  view,
  choice,
  onLeave,
}: {
  provider: RuntimeProviderOption;
  hidden: readonly string[];
  title: string;
  view: AccountQuotaView;
  choice: SidebarLimitChoice;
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
      <SidebarLimitPicker windows={view.quota?.snapshot?.windows ?? []} choice={choice} />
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
  { shown, blocked }: ShownWindow,
  isFast: boolean,
  locale: string,
): string {
  if (!shown) return t("quota.account.unavailable", "unavailable");
  const main = windowReading(t, shown, locale);
  if (isFast) return `${main}, ${t("quota.pace.fastShort", "too fast to last until the reset")}`;
  return blocked ? `${main}, ${windowReading(t, blocked, locale)}` : main;
}

function windowReading(
  t: UiTranslator,
  { window, level, leftPercent }: QuotaWindowView,
  locale: string,
): string {
  const label = quotaWindowLabel(t, window, locale);
  if (leftPercent == null) return `${label}, ${t("quota.details.unknown", "Unknown")}`;
  if (level === "reached") return `${label}, ${t("quota.account.reached", "Limit reached")}`;
  const left = t("quota.details.left", "{{percent}}% left", {
    percent: formatExactNumber(formatLeft(leftPercent), locale),
  });
  return `${label}, ${left}`;
}
