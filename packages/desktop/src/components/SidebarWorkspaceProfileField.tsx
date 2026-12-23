import { useId, type ReactElement } from "react";
import { Check, ChevronsUpDown, LoaderCircle } from "lucide-react";
import { useAgentCatalog, useAgentProfiles, type RuntimeProviderOption } from "@/api/agentRuntime";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { SidebarWorkspace } from "@/lib/sidebar-workspaces";

type ProfilePreference = SidebarWorkspace["defaultProfile"];

function ProfileOptions({
  provider,
  selectedId,
  onChange,
}: {
  provider: RuntimeProviderOption;
  selectedId: string | undefined;
  onChange: (value: ProfilePreference) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const id = useId();
  const profiles = useAgentProfiles(provider.id);
  const options = profiles.data?.profiles ?? [];
  return (
    <>
      <DropdownMenuSeparator />
      <div role="group" aria-labelledby={id}>
        <DropdownMenuLabel id={id}>{provider.label}</DropdownMenuLabel>
        {profiles.isLoading && (
          <DropdownMenuItem disabled>
            <LoaderCircle aria-hidden className="animate-spin" />
            {t("sidebar.workspaces.loadingProfiles", "Loading profiles…")}
          </DropdownMenuItem>
        )}
        {profiles.isError && (
          <DropdownMenuItem disabled>
            {apiErrorMessage(
              profiles.error,
              t("sidebar.workspaces.profilesFailed", "Could not load profiles."),
            )}
          </DropdownMenuItem>
        )}
        {options.map((profile) => (
          <DropdownMenuItem
            key={profile.id}
            role="menuitemradio"
            aria-checked={selectedId === profile.id}
            onSelect={() => onChange({ providerId: provider.id, profileId: profile.id })}
          >
            <span className="min-w-0 flex-1 truncate">{profile.label}</span>
            {selectedId === profile.id && <Check aria-hidden />}
          </DropdownMenuItem>
        ))}
      </div>
    </>
  );
}

export function SidebarWorkspaceProfileField({
  value,
  disabled,
  onChange,
}: {
  value: ProfilePreference;
  disabled: boolean;
  onChange: (value: ProfilePreference) => void;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const id = useId();
  const catalog = useAgentCatalog();
  const providers = catalog.data?.providers.filter(({ profile_capability }) => profile_capability);
  const provider = providers?.find(({ id }) => id === value?.providerId);
  const profiles = useAgentProfiles(provider?.id);
  if (!value && !providers?.length) return null;

  const selected = profiles.data?.profiles.find(({ id }) => id === value?.profileId);
  const unavailable =
    !!value && ((catalog.isSuccess && !provider) || (profiles.isSuccess && !selected));
  const queryError = catalog.error ?? profiles.error;
  const loading = catalog.isLoading || profiles.isLoading;
  const inherit = t("sidebar.workspaces.inherit", "Use global default");
  const label = value
    ? `${provider?.label ?? value.providerId} · ${selected?.label ?? value.profileId}`
    : inherit;

  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {t("sidebar.workspaces.profile", "Default profile")}
      </label>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            id={id}
            variant="outline"
            className="w-full justify-between"
            disabled={disabled}
            aria-busy={loading}
          >
            <span className="truncate">{label}</span>
            {loading ? (
              <LoaderCircle aria-hidden className="animate-spin" />
            ) : (
              <ChevronsUpDown aria-hidden className="text-muted-foreground" />
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width)">
          <DropdownMenuItem
            role="menuitemradio"
            aria-checked={!value}
            onSelect={() => onChange(undefined)}
          >
            <span className="flex-1">{inherit}</span>
            {!value && <Check aria-hidden />}
          </DropdownMenuItem>
          {providers?.map((provider) => (
            <ProfileOptions
              key={provider.id}
              provider={provider}
              selectedId={provider.id === value?.providerId ? value.profileId : undefined}
              onChange={onChange}
            />
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {queryError && (
        <p className="text-xs text-destructive" role="alert">
          {apiErrorMessage(
            queryError,
            t("sidebar.workspaces.profilesFailed", "Could not load profiles."),
          )}
        </p>
      )}
      {unavailable && (
        <p className="text-xs text-muted-foreground">
          {t("sidebar.workspaces.profileUnavailable", "This profile is no longer available.")}
        </p>
      )}
    </div>
  );
}
