import type { UiTranslator } from "@/lib/i18n/ui";
import type { CustomTabStatus } from "./custom-tab-model";

/**
 * Ready, blocking, waiting for the user or the build (DESIGN.md status colors),
 * or muted: it informs, there is nothing to fix here.
 */
export type StatusTone = "ready" | "blocking" | "waiting" | "muted";

export const CUSTOM_TAB_STATUS: Record<
  CustomTabStatus,
  (t: UiTranslator) => { tone: StatusTone; label: string }
> = {
  blocked: (t) => ({ tone: "blocking", label: t("customTabs.status.blocked", "Blocked") }),
  valid: (t) => ({ tone: "ready", label: t("customPlugins.state.ready", "Ready") }),
  invalid: (t) => ({ tone: "blocking", label: t("customPlugins.state.invalid", "Invalid") }),
  // Nothing to act on here; the card says which platforms it runs on.
  unavailable: (t) => ({ tone: "muted", label: t("customTabs.status.unavailable", "Unavailable") }),
  "not-built": (t) => ({ tone: "waiting", label: t("customPlugins.state.notBuilt", "Not built") }),
};
