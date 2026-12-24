import { useId, useMemo, useSyncExternalStore, type ReactElement } from "react";
import { Check, ChevronDown, ChevronsUpDown, LoaderCircle } from "lucide-react";
import { useAgentCatalog, useAgentProfiles } from "@/api/agentRuntime";
import {
  AdaptiveMenu,
  AdaptiveMenuContent,
  AdaptiveMenuItem,
  AdaptiveMenuTrigger,
} from "@/components/PhoneSheetMenu";
import { RuntimeModelPicker } from "@/components/RuntimeModelPicker";
import { pickerProviderFromCatalog } from "@/components/runtimeModelPickerGroups";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useIsMobile } from "@/hooks/useIsMobile";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { resolveProviderModelAlias } from "@/lib/provider-model-aliases";
import type { SidebarWorkspace } from "@/lib/sidebar-workspaces";
import { allThemes, type ThemeAppearance } from "@/lib/themes";
import { themeDisplayLabel } from "@/lib/themes/display";
import { getUserThemesVersion, subscribeUserThemes } from "@/lib/themes/user-registry";
import { availableCatalogProviders } from "@/shared/models";

interface ModelFieldProps {
  value: SidebarWorkspace["defaultModel"];
  profile: SidebarWorkspace["defaultProfile"];
  disabled: boolean;
  onChange: (value: SidebarWorkspace["defaultModel"]) => void;
}

export function SidebarWorkspaceModelField({
  value,
  profile,
  disabled,
  onChange,
}: ModelFieldProps): ReactElement {
  const { t } = useUiTranslation();
  const id = useId();
  const profiles = useAgentProfiles(profile?.providerId);
  const hasProfile = profiles.data?.profiles.some(({ id }) => id === profile?.profileId);
  const catalog = useAgentCatalog(
    hasProfile && profile
      ? { provider: profile.providerId, profile: profile.profileId }
      : undefined,
  );
  const loading = profiles.isLoading || catalog.isLoading;
  const providers = useMemo(
    () =>
      availableCatalogProviders(catalog.data?.providers).map((provider) =>
        pickerProviderFromCatalog({
          ...provider,
          models: provider.models.filter((model) => !model.discovery && !model.providerDefault),
        }),
      ),
    [catalog.data?.providers],
  );
  const provider = providers.find(({ id }) => id === value?.providerId);
  const model = provider?.models.find(({ id }) => id === value?.modelId);
  const inherit = t("sidebar.workspaces.inherit", "Use global default");
  const selectedLabel = value ? (model?.label ?? value.modelId) : inherit;

  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {t("sidebar.workspaces.model", "Default model")}
      </label>
      <RuntimeModelPicker
        providers={providers}
        selectedProviderId={value?.providerId}
        selectedModelId={value?.modelId}
        resolveSelectedModelId={resolveProviderModelAlias}
        onSelect={(providerId, modelId) => onChange({ providerId, modelId })}
        action={{
          id: "inherit",
          label: inherit,
          selected: !value,
          onSelect: () => onChange(undefined),
        }}
        align="start"
        trigger={
          <Button
            type="button"
            id={id}
            variant="outline"
            className="w-full justify-between"
            disabled={disabled || loading}
            aria-busy={loading}
          >
            <span className="truncate">{selectedLabel}</span>
            {loading ? (
              <LoaderCircle aria-hidden className="animate-spin" />
            ) : (
              <ChevronsUpDown aria-hidden className="text-muted-foreground" />
            )}
          </Button>
        }
      />
      {catalog.isError && (
        <p className="text-xs text-destructive" role="alert">
          {apiErrorMessage(
            catalog.error,
            t("sidebar.workspaces.catalogFailed", "Could not load the model catalog."),
          )}
        </p>
      )}
    </div>
  );
}

interface ThemeFieldProps {
  appearance: ThemeAppearance;
  value: string | undefined;
  disabled: boolean;
  onChange: (value: string | undefined) => void;
}

const INHERITED_THEME = "inherit";

export function SidebarWorkspaceThemeField({
  appearance,
  value,
  disabled,
  onChange,
}: ThemeFieldProps): ReactElement {
  const { t } = useUiTranslation();
  const id = useId();
  const phone = useIsMobile();
  useSyncExternalStore(subscribeUserThemes, getUserThemesVersion, getUserThemesVersion);
  const themes = allThemes().filter((theme) => theme.appearance === appearance);
  const label =
    appearance === "light"
      ? t("sidebar.workspaces.lightTheme", "Light theme")
      : t("sidebar.workspaces.darkTheme", "Dark theme");
  const selected = value ?? INHERITED_THEME;
  const inherit = t("sidebar.workspaces.inherit", "Use global default");
  const options: { id: string; label: string; disabled?: boolean }[] = [
    { id: INHERITED_THEME, label: inherit },
    ...themes.map((theme) => ({ id: theme.id, label: themeDisplayLabel(theme, t) })),
  ];
  if (value && !options.some(({ id }) => id === value)) {
    options.splice(1, 0, {
      id: value,
      label: t("sidebar.workspaces.themeUnavailable", "Theme unavailable ({{theme}})", {
        theme: value,
      }),
      disabled: true,
    });
  }
  const choose = (themeId: string): void =>
    onChange(themeId === INHERITED_THEME ? undefined : themeId);

  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {phone ? (
        <AdaptiveMenu>
          <AdaptiveMenuTrigger asChild>
            <Button
              type="button"
              id={id}
              variant="outline"
              className="h-11 w-full justify-between"
              disabled={disabled}
            >
              <span className="truncate">{options.find(({ id }) => id === selected)?.label}</span>
              <ChevronDown aria-hidden className="text-muted-foreground" />
            </Button>
          </AdaptiveMenuTrigger>
          <AdaptiveMenuContent sheetTitle={label} sheetTitleVisible>
            {options.map((option) => (
              <AdaptiveMenuItem
                key={option.id}
                aria-current={option.id === selected || undefined}
                disabled={option.disabled}
                onSelect={() => choose(option.id)}
              >
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                {option.id === selected && <Check aria-hidden />}
              </AdaptiveMenuItem>
            ))}
          </AdaptiveMenuContent>
        </AdaptiveMenu>
      ) : (
        <Select value={selected} disabled={disabled} onValueChange={choose}>
          <SelectTrigger id={id} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {options.map((option) => (
              <SelectItem key={option.id} value={option.id} disabled={option.disabled}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  );
}
