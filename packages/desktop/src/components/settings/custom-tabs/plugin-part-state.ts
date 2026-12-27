import type { PluginBundleMember, PluginBundleMemberState } from "@/api/generated";
import type { UiTranslator } from "@/lib/i18n/ui";
import type { MarketplaceListing } from "@/lib/marketplace-listings";
import type { TabGlance } from "./custom-tab-model";
import { CUSTOM_TAB_STATUS, type StatusTone } from "./custom-tab-status";

/** What the page says of one part: its state, and what to do about it. */
export interface PartStatus {
  tone: StatusTone;
  label: string;
  /** `null` for a part that runs: there is nothing left to do. */
  hint: string | null;
}

const TONES: Record<PluginBundleMemberState, StatusTone> = {
  ready: "ready",
  off: "muted",
  needs_approval: "waiting",
  not_built: "waiting",
  invalid: "blocking",
  not_registered: "waiting",
  restart_required: "waiting",
  not_supported_locally: "muted",
};

export function partStatus(part: PluginBundleMember, t: UiTranslator): PartStatus {
  const { label, hint } = stateCopy(part, t);
  // The service's own reason says more than the general advice.
  return { tone: TONES[part.state], label, hint: part.detail ?? hint };
}

function stateCopy(
  { kind, state }: PluginBundleMember,
  t: UiTranslator,
): Pick<PartStatus, "label" | "hint"> {
  switch (state) {
    case "ready":
      return { label: t("customPlugins.state.ready", "Ready"), hint: null };
    case "off":
      return {
        label: t("customPlugins.state.off", "Off"),
        // A tab or a page has its switches in its own part.
        hint:
          kind === "provider"
            ? t("customPlugins.state.providerOffHint", "Turn it on in Settings → Providers.")
            : null,
      };
    case "needs_approval":
      return {
        label: t("customTabs.card.needsConsent", "Needs consent"),
        hint: null,
      };
    case "not_built":
      return {
        label: t("customPlugins.state.notBuilt", "Not built"),
        hint: t("customPlugins.state.notBuiltHint", "Ask the agent in its project to build it."),
      };
    case "invalid":
      return {
        label: t("customPlugins.state.invalid", "Invalid"),
        hint: t("customPlugins.state.invalidHint", "Ask the agent in its project to fix it."),
      };
    case "not_registered":
      return {
        label: t("customPlugins.state.notRegistered", "Not registered"),
        hint: t(
          "customPlugins.state.notRegisteredHint",
          "Register it to use it as an agent on this computer.",
        ),
      };
    case "restart_required":
      return {
        label: t("customPlugins.state.restartRequired", "Restart needed"),
        hint: t(
          "customPlugins.state.restartRequiredHint",
          "Restart Cadencr to use its latest build.",
        ),
      };
    case "not_supported_locally":
      return {
        label: t("customPlugins.state.notSupportedLocally", "Once installed"),
        hint: t(
          "customPlugins.state.notSupportedLocallyHint",
          "Cadencr runs a language server only once its plugin is installed.",
        ),
      };
  }
}

/** An installed part that is not a tab or a page: those have switches of their own. */
export function installedPartStatus(
  { installed, kind }: MarketplaceListing,
  t: UiTranslator,
): PartStatus {
  if (installed?.blocked)
    return {
      tone: "blocking",
      label: t("customTabs.status.blocked", "Blocked"),
      hint: installed.blocked,
    };
  if (installed?.error)
    return {
      tone: "blocking",
      label: t("marketplace.pluginBits.needsAttention", "Needs attention"),
      hint: installed.error,
    };
  if (installed?.restartRequired)
    return {
      tone: "waiting",
      label: t("customPlugins.state.restartRequired", "Restart needed"),
      hint: null,
    };
  if (kind === "provider" && installed?.enabled === false)
    return { tone: "muted", label: t("customPlugins.state.off", "Off"), hint: null };
  return { tone: "ready", label: t("customPlugins.state.ready", "Ready"), hint: null };
}

/** The same for a tab or a page, whose header already says where it is on. */
export function tabPartStatus(glance: TabGlance, t: UiTranslator): PartStatus {
  const { tone, label } = glanceCopy(glance, t);
  return { tone, label, hint: null };
}

function glanceCopy(
  { status, off, paused }: TabGlance,
  t: UiTranslator,
): Pick<PartStatus, "tone" | "label"> {
  if (status !== "valid") return CUSTOM_TAB_STATUS[status](t);
  if (paused) return { tone: "waiting", label: t("customTabs.card.needsConsent", "Needs consent") };
  if (off) return { tone: "muted", label: t("customPlugins.state.off", "Off") };
  return CUSTOM_TAB_STATUS.valid(t);
}

const URGENCY: readonly StatusTone[] = ["blocking", "waiting", "ready", "muted"];

/** What a closed card says for all its parts: the state that needs the user most. */
export function mostUrgent(statuses: readonly PartStatus[]): PartStatus | null {
  return (
    statuses.toSorted((a, b) => URGENCY.indexOf(a.tone) - URGENCY.indexOf(b.tone)).at(0) ?? null
  );
}
