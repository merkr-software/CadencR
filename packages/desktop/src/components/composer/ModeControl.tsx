import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { memo, useEffect, useRef, useState, type ReactElement } from "react";
import { AlertTriangle, Check, ChevronDown } from "lucide-react";
import {
  AdaptiveMenu,
  AdaptiveMenuContent,
  AdaptiveMenuItem,
  AdaptiveMenuLabel,
  AdaptiveMenuTrigger,
} from "@/components/PhoneSheetMenu";
import { cn } from "@/lib/utils";
import type { GuideAnchor } from "@/lib/guides/guide-anchor";
import { type ModeRisk, getVisibleModes, type ProviderMode } from "@/lib/provider-modes";
import { activeProviderMode } from "@/lib/active-provider-mode";
import type { RuntimeProviderModeOption } from "@/api/agentRuntime";
import type { AccessMode } from "@/types/access-mode";
import type { PermissionMode } from "@/types/permission-mode";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import { KbdShortcut } from "../KbdShortcut";
import { ShortcutTooltip } from "../ShortcutTooltip";

export interface ModeControlProps {
  providerId?: string;
  permissionMode?: PermissionMode;
  /** The provider's access axis, when the session has one. */
  accessMode?: AccessMode;
  enabledOptInModes?: PermissionMode[];
  providerModes?: readonly RuntimeProviderModeOption[];
  /** Jump straight to a mode from the menu (the control hides without it). */
  onSelect?: (mode: PermissionMode) => void;
  /** Why the active mode won't hold with the current model, if it won't. */
  incompatibleReason?: string | null;
  /** Off where Shift+Tab doesn't set this control: the schedule editor, a skill wizard without the keys. */
  showShortcut?: boolean;
  /** `guideAnchor()`, on the control a guide explains. */
  anchor?: GuideAnchor;
}

/**
 * The autonomy control of the composer's instrument row. Shows the active
 * mode in the provider's own color (the one users know from its CLI), opens a
 * menu listing every mode with a provider-neutral autonomy gloss
 * (no blind cycling), and announces every change — including Shift+Tab ones —
 * visually (a brief flash) and to screen readers.
 */
export const ModeControl = memo(function ModeControl({
  providerId,
  permissionMode,
  accessMode,
  enabledOptInModes,
  providerModes,
  onSelect,
  incompatibleReason,
  showShortcut = true,
  anchor,
}: ModeControlProps): ReactElement | null {
  const { t, i18n } = useUiTranslation();
  const visible = getVisibleModes(providerId, enabledOptInModes ?? [], providerModes);
  const active = activeProviderMode({
    providerId,
    permissionMode,
    accessMode,
    enabledOptInModes,
    providerModes,
  });
  const announcement = useModeAnnouncement(active, providerId, i18n.language, t);
  const cycleKeys = useShortcutKeys("agent-permission-mode");
  const shortcutKeys = showShortcut ? cycleKeys : undefined;
  const [open, setOpen] = useState(false);
  if (!active || !onSelect) return null;

  const choose = (mode: ProviderMode): void => {
    if (mode.id !== permissionMode) onSelect(mode.id);
  };

  return (
    <>
      <AdaptiveMenu open={open} onOpenChange={setOpen}>
        <ShortcutTooltip
          label={t("conversation.stream.metaBarSections.mode", "{{mode}} mode", {
            mode: active.label,
          })}
          keys={shortcutKeys}
          disabled={open}
          className="min-w-0"
        >
          <AdaptiveMenuTrigger asChild>
            <button
              type="button"
              data-composer-mode
              {...anchor}
              data-risk={active.risk}
              key={announcement.flashKey}
              aria-label={t(
                "conversation.composer.modeControl.accessibleMode",
                "Mode: {{label}}. {{risk}}. {{description}}",
                {
                  label: active.label,
                  risk: modeRiskLabel(t, active.risk),
                  description: active.description,
                },
              )}
              className={cn(
                "composer-instrument min-w-0 gap-1.5",
                announcement.flashKey && "composer-mode-flash",
              )}
              style={{ color: active.tone }}
            >
              <active.icon className="size-3.5 shrink-0" />
              <span className="truncate">{active.label}</span>
              {incompatibleReason && (
                <AlertTriangle
                  className="size-3.5 shrink-0 text-[var(--acc-yellow)]"
                  aria-label={incompatibleReason}
                />
              )}
              <ChevronDown className="size-3 shrink-0 opacity-50" />
            </button>
          </AdaptiveMenuTrigger>
        </ShortcutTooltip>
        <ModeMenuContent
          visible={visible}
          activeId={active.id}
          incompatibleReason={incompatibleReason}
          shortcutKeys={shortcutKeys}
          onChoose={choose}
        />
      </AdaptiveMenu>
      <span className="sr-only" role="status" aria-live="polite">
        {announcement.text}
      </span>
    </>
  );
});

/** Every mode the user can pick, with what each lets the agent do on its own. */
function ModeMenuContent({
  visible,
  activeId,
  incompatibleReason,
  shortcutKeys,
  onChoose,
}: {
  visible: readonly ProviderMode[];
  activeId: ProviderMode["id"];
  incompatibleReason?: string | null;
  shortcutKeys?: string[];
  onChoose: (mode: ProviderMode) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <AdaptiveMenuContent
      side="top"
      align="start"
      className="w-72 p-1"
      sheetTitle={t("conversation.composer.modeControl.sheetTitle", "Mode")}
    >
      <AdaptiveMenuLabel className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
        {t("conversation.composer.modeControl.autonomy", "Autonomy")}
        {shortcutKeys && <KbdShortcut keys={shortcutKeys} scope="agent" />}
      </AdaptiveMenuLabel>
      {visible.map((mode) => (
        <AdaptiveMenuItem
          key={mode.id}
          onSelect={() => onChoose(mode)}
          className="items-start gap-2.5 py-2"
        >
          <mode.icon className="mt-0.5 size-3.5 shrink-0" style={{ color: mode.tone }} />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-[13px] font-medium">{mode.label}</span>
            <span className="text-xs text-muted-foreground">
              {modeRiskLabel(t, mode.risk)} · {mode.description}
            </span>
          </span>
          {mode.id === activeId && <Check className="mt-0.5 size-3.5 shrink-0" />}
        </AdaptiveMenuItem>
      ))}
      {incompatibleReason && (
        <p className="mx-2 mt-1 mb-1.5 flex gap-1.5 text-xs text-[var(--acc-yellow)]">
          <AlertTriangle className="mt-px size-3 shrink-0" />
          {incompatibleReason}
        </p>
      )}
    </AdaptiveMenuContent>
  );
}

function modeRiskLabel(t: UiTranslator, risk: ModeRisk): string {
  switch (risk) {
    case "read":
      return t("conversation.composer.modeControl.read", "Read-only");
    case "ask":
      return t("conversation.composer.modeControl.ask", "Asks before acting");
    case "edits":
      return t("conversation.composer.modeControl.edits", "Edits without asking");
    case "auto":
      return t("conversation.composer.modeControl.auto", "Acts on its own");
    case "bypass":
      return t("conversation.composer.modeControl.bypass", "No guardrails");
  }
}

/**
 * Tracks mode changes after mount: a key that restarts the flash animation
 * and a sentence for the live region. The first render announces nothing.
 */
function useModeAnnouncement(
  active: ProviderMode | null,
  providerId: string | undefined,
  language: string,
  t: UiTranslator,
): { flashKey: number; text: string } {
  const modeId = active?.id;
  const label = active?.label;
  const risk = active?.risk;
  const previous = useRef({ modeId, providerId, language });
  const [state, setState] = useState({ flashKey: 0, text: "" });
  useEffect(() => {
    const last = previous.current;
    previous.current = { modeId, providerId, language };
    if (last.providerId !== providerId || last.language !== language || !modeId) {
      setState((current) => (current.text ? { ...current, text: "" } : current));
    } else if (last.modeId && last.modeId !== modeId && label && risk) {
      const text = t(
        "conversation.composer.modeControl.changed",
        "Mode changed to {{label}}: {{risk}}",
        {
          label,
          risk: modeRiskLabel(t, risk),
        },
      );
      setState((current) => ({ flashKey: current.flashKey + 1, text }));
    }
  }, [modeId, providerId, language, label, risk, t]);
  return state;
}
