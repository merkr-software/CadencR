import { useUiTranslation } from "@/lib/i18n/ui";
import { useMemo, useState, type ReactElement, type SetStateAction } from "react";
import { ChevronDownIcon, CircleDashedIcon, Loader2Icon, XIcon } from "lucide-react";
import { AgentIcon } from "@/components/AgentIcon";
import { useAgentCatalog, type RuntimeProviderOption } from "@/api/agentRuntime";
import { ModelMetaChip, type Provider } from "@/components/agent-session/ModelMetaChip";
import { RuntimeModelPicker } from "@/components/RuntimeModelPicker";
import { pickerProviderFromCatalog } from "@/components/runtimeModelPickerGroups";
import { useEnabledOptInModes } from "@/hooks/useEnabledOptInModes";
import { useShortcutLabel } from "@/hooks/useShortcutLabel";
import { apiErrorMessage } from "@/lib/api-errors";
import { resolveProviderModelAlias } from "@/lib/provider-model-aliases";
import {
  isValidFlagToken,
  resolveVirtualSkillCatalogTarget,
  visibleVirtualSkillModes,
  type VirtualSkillConfig,
  type VirtualSkillConfigUpdate,
} from "@/lib/virtual-skill-config";
import { availableCatalogProviders } from "@/shared/models";
import { nextThinkingEffort } from "@/shared/thinking-effort";
import { ModeControl } from "./ModeControl";
import { useWizardShortcut } from "./useSkillWizardFocus";

interface VirtualSkillAgentControlsProps {
  config: VirtualSkillConfig;
  onChange: (config: VirtualSkillConfigUpdate) => void;
  /** The wizard holds focus: the composer's model, mode and effort chords land here. */
  shortcutsActive: boolean;
}

/**
 * Provider, model, thinking effort and autonomy mode of the sessions a skill
 * spawns — the composer's own model and mode instruments, driven from the
 * wizard's configuration instead of the live session (whose settings stay
 * untouched). Until a model — or a mode — is picked the agent chooses,
 * following the skill's own guidance (a read-only reviewer on another model,
 * for instance). Each control sits in a composer group, so the composer's
 * hairlines separate them.
 */
export function VirtualSkillAgentControls({
  config,
  onChange,
  shortcutsActive,
}: VirtualSkillAgentControlsProps): ReactElement {
  const { t } = useUiTranslation();
  const catalog = useAgentCatalog();
  const providers = useMemo(
    () => availableCatalogProviders(catalog.data?.providers),
    [catalog.data?.providers],
  );
  const pickerProviders = useMemo(
    (): Provider[] =>
      providers
        .filter((provider) => isValidFlagToken(provider.id))
        .map((provider) => {
          const picked = pickerProviderFromCatalog(provider);
          return {
            ...picked,
            models: picked.models.filter((model) => isValidFlagToken(model.id)),
          };
        })
        .filter((provider) => provider.models.length > 0),
    [providers],
  );
  const [pickerOpen, setPickerOpen] = useState(false);
  const catalogFailed = catalog.isError && !catalog.data;
  useWizardShortcut(
    "agent-model-picker",
    () => setPickerOpen(true),
    shortcutsActive && !catalog.isLoading && !catalogFailed,
  );

  if (catalogFailed) {
    return (
      <p data-composer-group className="px-1 text-[11px] text-destructive" role="alert">
        {apiErrorMessage(
          catalog.error,
          t(
            "conversation.composer.virtualSkillAgentControls.loadAgentsFailed",
            "Could not load the installed agents.",
          ),
        )}
      </p>
    );
  }
  if (catalog.isLoading) {
    return (
      <span data-composer-group className="flex items-center" role="status">
        <span className="composer-instrument gap-1.5 text-muted-foreground">
          <Loader2Icon className="size-3.5 animate-spin" aria-hidden />
          {t("conversation.composer.virtualSkillAgentControls.loadingAgents", "Loading agents…")}
        </span>
      </span>
    );
  }

  const pick = (providerId: string, modelId: string): void => {
    onChange((current) => {
      const sameProvider = providerId === current.target?.providerId;
      return {
        ...current,
        target: { providerId, modelId },
        // Effort levels are per model, modes per provider. A model alone pins no
        // mode: the agent keeps choosing it until the user does.
        thinking: undefined,
        permissionMode: sameProvider ? current.permissionMode : undefined,
      };
    });
  };

  if (!config.target) {
    return (
      <UnpinnedAgentControl
        pickerOpen={pickerOpen}
        onPickerOpenChange={setPickerOpen}
        pickerProviders={pickerProviders}
        onPick={pick}
      />
    );
  }

  return (
    <PinnedAgentControls
      config={config}
      shortcutsActive={shortcutsActive}
      target={config.target}
      providers={providers}
      pickerProviders={pickerProviders}
      pickerOpen={pickerOpen}
      onPickerOpenChange={setPickerOpen}
      onPick={pick}
      onChange={onChange}
    />
  );
}

function UnpinnedAgentControl({
  pickerOpen,
  onPickerOpenChange,
  pickerProviders,
  onPick,
}: {
  pickerOpen: boolean;
  onPickerOpenChange: (open: boolean) => void;
  pickerProviders: Provider[];
  onPick: (providerId: string, modelId: string) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <span data-composer-group className="flex items-center">
      <RuntimeModelPicker
        open={pickerOpen}
        onOpenChange={onPickerOpenChange}
        providers={pickerProviders}
        resolveSelectedModelId={resolveProviderModelAlias}
        onSelect={onPick}
        align="start"
        trigger={
          <button
            type="button"
            className="composer-instrument min-w-0 gap-1.5 text-muted-foreground hover:text-foreground"
            aria-label={t(
              "conversation.composer.virtualSkillAgentControls.modelTheAgentPicksChooseAModel",
              "Model: the agent picks. Choose a model",
            )}
          >
            <AgentIcon className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">
              {t(
                "conversation.composer.virtualSkillAgentControls.agentPicksTheModel",
                "Agent picks the model",
              )}
            </span>
            <ChevronDownIcon className="size-3 shrink-0 opacity-50" aria-hidden />
          </button>
        }
      />
    </span>
  );
}

interface PinnedAgentControlsProps extends VirtualSkillAgentControlsProps {
  target: NonNullable<VirtualSkillConfig["target"]>;
  providers: RuntimeProviderOption[];
  pickerProviders: Provider[];
  pickerOpen: boolean;
  onPickerOpenChange: (open: boolean) => void;
  onPick: (providerId: string, modelId: string) => void;
}

function PinnedAgentControls({
  config,
  shortcutsActive,
  target,
  providers,
  pickerProviders,
  pickerOpen,
  onPickerOpenChange,
  onPick,
  onChange,
}: PinnedAgentControlsProps): ReactElement {
  const { t } = useUiTranslation();
  const { provider, thinkingLevels } = resolveVirtualSkillCatalogTarget(providers, target);
  const sameTarget = (current: VirtualSkillConfig): boolean =>
    current.target?.providerId === target.providerId && current.target?.modelId === target.modelId;

  useWizardShortcut(
    "agent-thinking",
    () => {
      onChange((current) => {
        if (!sameTarget(current)) return current;
        const thinking = nextThinkingEffort(thinkingLevels, current.thinking);
        return thinking ? { ...current, thinking } : current;
      });
    },
    shortcutsActive && thinkingLevels.length > 0,
  );

  return (
    <>
      <SkillModeControl
        provider={provider}
        providerId={target.providerId}
        permissionMode={config.permissionMode}
        onChange={(nextMode) =>
          onChange((current) => {
            if (current.target?.providerId !== target.providerId) return current;
            return {
              ...current,
              permissionMode:
                typeof nextMode === "function" ? nextMode(current.permissionMode) : nextMode,
            };
          })
        }
        shortcutsActive={shortcutsActive}
      />
      <span data-composer-group className="flex items-center">
        <ModelMetaChip
          variant="instrument"
          open={pickerOpen}
          onOpenChange={onPickerOpenChange}
          selection={target}
          pickerProviders={pickerProviders}
          // Provider and model are written together from the one selection.
          canChangeProvider={false}
          onModelChange={onPick}
          currentThinkingEffort={config.thinking}
          supportedThinkingEfforts={thinkingLevels}
          onThinkingEffortChange={(thinking) =>
            onChange((current) => (sameTarget(current) ? { ...current, thinking } : current))
          }
        />
        <button
          type="button"
          className="composer-instrument aspect-square justify-center px-0 text-muted-foreground hover:text-foreground"
          onClick={() =>
            onChange((current) => ({
              ...current,
              target: undefined,
              thinking: undefined,
              permissionMode: undefined,
            }))
          }
          aria-label={t(
            "conversation.composer.virtualSkillAgentControls.letTheAgentPickTheModel",
            "Let the agent pick the model",
          )}
          title={t(
            "conversation.composer.virtualSkillAgentControls.letTheAgentPickTheModel",
            "Let the agent pick the model",
          )}
        >
          <XIcon className="size-3.5" aria-hidden />
        </button>
      </span>
    </>
  );
}

/**
 * The spawned session's autonomy mode. Unset, the agent picks it (a reviewer
 * stays read-only); Shift+Tab walks "agent picks" → each mode → "agent picks".
 */
function SkillModeControl({
  provider,
  providerId,
  permissionMode,
  onChange,
  shortcutsActive,
}: {
  provider: RuntimeProviderOption | undefined;
  providerId: string;
  permissionMode: VirtualSkillConfig["permissionMode"];
  onChange: (mode: SetStateAction<VirtualSkillConfig["permissionMode"]>) => void;
  shortcutsActive: boolean;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const enabledOptInModes = useEnabledOptInModes(providerId);
  const filteredProviderModes = useMemo(
    () => provider?.modes?.filter((mode) => isValidFlagToken(mode.id)),
    [provider?.modes],
  );
  const modes = visibleVirtualSkillModes(provider, providerId, enabledOptInModes);
  const modeKeys = useShortcutLabel("agent-permission-mode");
  const cycle = (): void => {
    onChange((currentMode) => {
      if (!currentMode) return modes[0]?.id;
      const index = modes.findIndex((mode) => mode.id === currentMode);
      if (index < 0) return modes[0]?.id;
      return modes[index + 1]?.id;
    });
  };
  useWizardShortcut("agent-permission-mode", cycle, shortcutsActive && modes.length >= 2);
  if (modes.length < 2) return null;

  return (
    <span data-composer-group className="flex items-center">
      {permissionMode ? (
        <ModeControl
          providerId={providerId}
          permissionMode={permissionMode}
          enabledOptInModes={enabledOptInModes}
          providerModes={filteredProviderModes}
          onSelect={onChange}
        />
      ) : (
        <button
          type="button"
          className="composer-instrument min-w-0 gap-1.5 text-muted-foreground hover:text-foreground"
          onClick={cycle}
          aria-label={t(
            "conversation.composer.virtualSkillAgentControls.modeTheAgentPicksChooseAMode",
            "Mode: the agent picks. Choose a mode",
          )}
          title={t(
            "conversation.composer.virtualSkillAgentControls.pickModeHint",
            "The agent picks the mode. Click or {{shortcut}} to choose one",
            { shortcut: modeKeys },
          )}
        >
          <CircleDashedIcon className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">
            {t(
              "conversation.composer.virtualSkillAgentControls.agentPicksTheMode",
              "Agent picks the mode",
            )}
          </span>
        </button>
      )}
    </span>
  );
}
