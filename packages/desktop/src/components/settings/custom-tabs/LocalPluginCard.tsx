import { useCallback, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Package } from "lucide-react";
import { toast } from "@/lib/toast";
import {
  getPluginBundleListQueryKey,
  usePluginBundleRegisterProvider,
  type PluginBundleMember,
  type PluginBundleSummary,
  type PluginTabSummary,
} from "@/api/generated";
import { PluginTabIcon } from "@/components/plugin-tabs/PluginTabIcon";
import { IssueItem } from "@/components/plugin-tabs/TabIssueList";
import { SettingsBanner } from "@/components/settings/SettingsWarningsBanner";
import { Button } from "@/components/ui/button";
import { toastError } from "@/lib/api-errors";
import { isDesktopShell } from "@/lib/desktop-bridge";
import { translateUi, useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { AuthoringActions } from "./AuthoringActions";
import { tabGlance } from "./custom-tab-model";
import type { TabControls } from "./CustomTabCard";
import { StatusBadge } from "./CustomTabStatusBadge";
import { mostUrgent, partStatus, tabPartStatus, type PartStatus } from "./plugin-part-state";
import { pluginSummary } from "./plugin-parts";
import { PluginCard, type Disclosure } from "./PluginCard";
import { PlainPartRow, PluginPartList, TabPartRow } from "./PluginParts";
import { SetUpElsewhere } from "./SetUpElsewhere";
import type { OpenAuthoringProject } from "./useOpenCustomTabProject";

/**
 * A plugin of several parts being built on this computer: what each part
 * needs before Cadencr runs it, and the switches of its tabs and pages.
 */
export function LocalPluginCard({
  bundle,
  tabs,
  controls,
  opener,
  disclosure,
  partDisclosure,
}: {
  bundle: PluginBundleSummary;
  /** Its tabs and pages, as Cadencr runs them. */
  tabs: readonly PluginTabSummary[];
  controls: TabControls;
  opener: OpenAuthoringProject;
  disclosure: Disclosure;
  partDisclosure: (partId: string) => Disclosure;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const tabOf = (part: PluginBundleMember): PluginTabSummary | undefined => {
    const tab =
      part.kind === "tab" || part.kind === "page"
        ? tabs.find(({ id }) => id === part.id)
        : undefined;
    // Its own `tab.json` is fine, not what `plugin.json` says of it: only the
    // plugin knows, so the part says it.
    return part.state === "invalid" && tab?.status === "valid" ? undefined : tab;
  };
  const status = pluginStatus(bundle, tabOf, controls, t);
  return (
    <PluginCard
      disclosure={disclosure}
      icon={
        tabs[0]?.icon_svg ? (
          <PluginTabIcon svg={tabs[0].icon_svg} />
        ) : (
          <Package className="size-4" aria-hidden />
        )
      }
      name={bundle.name}
      version={bundle.version}
      badges={status ? <StatusBadge tone={status.tone}>{status.label}</StatusBadge> : null}
      summary={pluginSummary(
        bundle.members.map((part) => part.kind),
        bundle.description || bundle.id,
        t,
      )}
    >
      {bundle.errors.length > 0 ? (
        <div className="px-4 py-3">
          <SettingsBanner
            tone="blocking"
            role="alert"
            title={t("customPlugins.card.manifestErrors", "Problems in plugin.json")}
          >
            <ManifestIssues bundle={bundle} />
          </SettingsBanner>
        </div>
      ) : null}
      <PluginPartList>
        {bundle.members.map((part) => {
          const tab = tabOf(part);
          return tab ? (
            <TabPartRow
              key={part.path}
              tab={tab}
              controls={controls}
              disclosure={partDisclosure(tab.id)}
            />
          ) : (
            <PlainPartRow
              key={part.path}
              kind={part.kind}
              id={part.id}
              status={partStatus(part, t)}
              action={partAction(bundle, part)}
            />
          );
        })}
      </PluginPartList>
      <AuthoringActions
        id={bundle.id}
        dir={bundle.dir}
        kind="plugin"
        hasProject={bundle.authoring_project_id != null}
        opener={opener}
      />
    </PluginCard>
  );
}

function pluginStatus(
  bundle: PluginBundleSummary,
  tabOf: (part: PluginBundleMember) => PluginTabSummary | undefined,
  controls: TabControls,
  t: UiTranslator,
): PartStatus | null {
  if (bundle.errors.length > 0)
    return { tone: "blocking", label: t("customPlugins.state.invalid", "Invalid"), hint: null };
  return mostUrgent(
    bundle.members.map((part) => {
      const tab = tabOf(part);
      return tab ? tabPartStatus(tabGlance(tab, controls, t), t) : partStatus(part, t);
    }),
  );
}

function partAction(
  bundle: PluginBundleSummary,
  { kind, id, state }: PluginBundleMember,
): ReactNode {
  if (state === "not_registered")
    return isDesktopShell() ? (
      <RegisterProviderButton bundleId={bundle.id} providerId={id} />
    ) : null;
  if (kind === "theme" || (kind === "provider" && (state === "ready" || state === "off")))
    return <SetUpElsewhere kind={kind} name={bundle.name} />;
  return null;
}

function ManifestIssues({ bundle }: { bundle: PluginBundleSummary }): React.JSX.Element {
  return (
    <ul className="mt-1.5 space-y-1.5">
      {bundle.errors.map((issue, index) => (
        <IssueItem key={`${issue.code}-${index}`} issue={issue} message={issue.message} />
      ))}
    </ul>
  );
}

/** A provider runs a program as an agent: this computer takes it on when asked. */
function RegisterProviderButton({
  bundleId,
  providerId,
}: {
  bundleId: string;
  providerId: string;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const queryClient = useQueryClient();
  const { mutate, isPending } = usePluginBundleRegisterProvider();
  const register = useCallback((): void => {
    mutate(
      { id: bundleId, providerId },
      {
        onSuccess: (updated) => {
          queryClient.setQueryData<PluginBundleSummary[]>(getPluginBundleListQueryKey(), (all) =>
            all?.map((bundle) => (bundle.id === updated.id ? updated : bundle)),
          );
          toast.success(
            translateUi("customPlugins.card.registered", "“{{provider}}” is registered", {
              provider: providerId,
            }),
            {
              description: translateUi(
                "customPlugins.card.registeredDescription",
                "Restart Cadencr to use it as an agent.",
              ),
            },
          );
        },
        onError: (error) =>
          toastError(
            error,
            translateUi("customPlugins.card.registerError", "Could not register the provider"),
          ),
      },
    );
  }, [bundleId, mutate, providerId, queryClient]);
  return (
    <Button
      variant="outline"
      size="xs"
      className="shrink-0 gap-1.5"
      disabled={isPending}
      onClick={register}
    >
      {isPending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
      {t("customPlugins.card.register", "Register")}
    </Button>
  );
}
