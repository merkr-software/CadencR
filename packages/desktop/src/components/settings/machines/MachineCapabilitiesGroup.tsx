import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, RefreshCw } from "lucide-react";
import { toast } from "@/lib/toast";
import {
  getGetSelfNodeQueryKey,
  useRefreshSelfCapabilities,
  type NodeCapabilities,
  type NodeInfo,
} from "@/api/generated";
import { Button } from "@/components/ui/button";
import { apiErrorMessage } from "@/lib/api-errors";
import { formatAgo } from "@/lib/date-utils";
import { useUiTranslation } from "@/lib/i18n/ui";
import { ProviderIcon } from "@/lib/provider-icons";
import { SETTINGS_ANCHORS } from "../settings-anchor-ids";
import { SettingsGroup } from "../SettingsGroup";
import { SettingsRow } from "../SettingsRow";
import { ErrorRow, LoadingRow } from "../SettingsStateRows";
import { CapabilityState, type CapabilityTone } from "./CapabilityState";

/**
 * What this machine can run: each agent provider (found, version, signed in)
 * and Git. The service probes at startup; until that probe ends the node has
 * no capabilities, so the page joins it with a refresh.
 */
export function MachineCapabilitiesGroup({ node }: { node: NodeInfo }): React.JSX.Element {
  const { t, i18n } = useUiTranslation();
  const queryClient = useQueryClient();
  const refresh = useRefreshSelfCapabilities({
    mutation: {
      onSuccess: (fresh) => queryClient.setQueryData(getGetSelfNodeQueryKey(), fresh),
      // Without capabilities the group itself shows the failure (ErrorRow);
      // a toast only reports a failed re-check of results still shown.
      onError: (error) => {
        if (!node.capabilities) return;
        toast.error(t("settings.machines.capabilities.refreshError", "Could not check again"), {
          description: apiErrorMessage(error, t("settings.machines.unknownError", "unknown error")),
        });
      },
    },
  });
  const capabilities = node.capabilities ?? null;
  // Join the startup probe once instead of showing an empty list.
  const joined = useRef(false);
  const { mutate } = refresh;
  useEffect(() => {
    if (capabilities || joined.current) return;
    joined.current = true;
    mutate();
  }, [capabilities, mutate]);

  let body: React.ReactNode;
  if (capabilities) {
    body = <CapabilityRows capabilities={capabilities} />;
  } else if (refresh.isError && !refresh.isPending) {
    body = (
      <ErrorRow
        label={t(
          "settings.machines.capabilities.probeError",
          "Could not check this machine: {{error}}",
          {
            error: apiErrorMessage(
              refresh.error,
              t("settings.machines.unknownError", "unknown error"),
            ),
          },
        )}
      />
    );
  } else {
    body = (
      <LoadingRow
        label={t("settings.machines.capabilities.probing", "Checking agent providers and Git…")}
      />
    );
  }
  const checkedAgo = capabilities ? formatAgo(capabilities.probed_at, i18n.language) : null;
  return (
    <SettingsGroup
      id={SETTINGS_ANCHORS.machineCapabilities}
      title={t("settings.machines.capabilities.title", "What it can run")}
      description={
        checkedAgo
          ? t("settings.machines.capabilities.checked", "Checked {{ago}}.", { ago: checkedAgo })
          : undefined
      }
      action={
        <Button
          variant="ghost"
          size="sm"
          disabled={refresh.isPending}
          onClick={() => refresh.mutate()}
        >
          {refresh.isPending ? (
            <Loader2 className="animate-spin" aria-hidden />
          ) : (
            <RefreshCw aria-hidden />
          )}
          {refresh.isPending
            ? t("settings.machines.capabilities.checking", "Checking…")
            : t("settings.machines.capabilities.refresh", "Check again")}
        </Button>
      }
      bare={!capabilities}
    >
      {body}
    </SettingsGroup>
  );
}

function CapabilityRows({ capabilities }: { capabilities: NodeCapabilities }): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <>
      <SettingsRow
        label={t("settings.machines.capabilities.execute", "Runs agents")}
        description={
          capabilities.can_execute
            ? t(
                "settings.machines.capabilities.executeYes",
                "Git works and at least one provider is ready.",
              )
            : t(
                "settings.machines.capabilities.executeNo",
                "Needs Git and an installed provider that is not signed out.",
              )
        }
        control={
          <CapabilityState
            tone={capabilities.can_execute ? "ready" : "action"}
            label={
              capabilities.can_execute
                ? t("settings.machines.capabilities.ready", "Ready")
                : t("settings.machines.capabilities.notReady", "Not ready")
            }
          />
        }
      />
      {capabilities.providers.map((provider) => {
        const { tone, label } = providerState(provider, t);
        return (
          <SettingsRow
            key={provider.id}
            divided
            align="start"
            label={
              <span className="flex items-center gap-2">
                <ProviderIcon
                  providerId={provider.id}
                  alt=""
                  className="size-4 shrink-0 rounded-sm"
                />
                {provider.label}
                {provider.version ? (
                  <span className="font-mono text-xs font-normal text-muted-foreground">
                    {provider.version}
                  </span>
                ) : null}
              </span>
            }
            description={provider.detail ?? undefined}
            control={<CapabilityState tone={tone} label={label} />}
          />
        );
      })}
      <SettingsRow
        divided
        align="start"
        label={
          <span className="flex items-center gap-2">
            {t("settings.machines.capabilities.git", "Git")}
            {capabilities.git.version ? (
              <span className="font-mono text-xs font-normal text-muted-foreground">
                {capabilities.git.version}
              </span>
            ) : null}
          </span>
        }
        description={capabilities.git.detail ?? undefined}
        control={
          <CapabilityState
            tone={capabilities.git.available ? "ready" : "action"}
            label={
              capabilities.git.available
                ? t("settings.machines.capabilities.available", "Available")
                : t("settings.machines.capabilities.notFound", "Not found")
            }
          />
        }
      />
    </>
  );
}

function providerState(
  provider: NodeCapabilities["providers"][number],
  t: ReturnType<typeof useUiTranslation>["t"],
): { tone: CapabilityTone; label: string } {
  if (!provider.installed) {
    return {
      tone: "off",
      label: t("settings.machines.capabilities.notInstalled", "Not installed"),
    };
  }
  if (provider.authenticated === true) {
    return { tone: "ready", label: t("settings.machines.capabilities.connected", "Connected") };
  }
  if (provider.authenticated === false) {
    return {
      tone: "action",
      label: t("settings.machines.capabilities.notConnected", "Not connected"),
    };
  }
  return { tone: "unknown", label: t("settings.machines.capabilities.unknown", "Unknown") };
}
