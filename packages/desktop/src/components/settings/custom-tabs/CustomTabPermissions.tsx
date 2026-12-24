import { useUiTranslation } from "@/lib/i18n/ui";
import { Globe, KeyRound, ShieldCheck } from "lucide-react";
import type { PluginTabSecretOrigin, PluginTabSummary } from "@/api/generated";
import { describeScope } from "./custom-tab-model";
import { CustomTabExecution } from "./CustomTabExecution";
import { NewMark } from "./CustomTabUpdateChanges";
import { secretOriginKey, type AddedAccess } from "./update-changes";

/**
 * What a tab may read, which sites it may reach and what it may run, in plain
 * words. The same list the consent dialog asks the user to accept, so the
 * card and the dialog never describe one permission two ways. Reviewing an
 * update, `added` marks what the installed version did not ask for.
 */
export function CustomTabPermissions({
  tab,
  added,
}: {
  tab: Pick<PluginTabSummary, "permissions" | "network" | "commands" | "backend" | "page">;
  added?: AddedAccess;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <div className="space-y-3">
      {tab.permissions.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {tab.page
            ? t(
                "customPages.access.noData",
                "No access to Cadencr's data. The page only sees its own settings, its own storage and the current theme.",
              )
            : t(
                "customTabs.customTabPermissions.noDataAccessTheTabOnlySees",
                "No data access. The tab only sees its own settings, storage and the current theme.",
              )}
        </p>
      ) : (
        <ul
          className="space-y-2"
          aria-label={t("customTabs.customTabPermissions.permissions", "Permissions")}
        >
          {tab.permissions.map((scope) => {
            const { title, description } = describeScope(scope, t);
            return (
              <li key={scope} className="flex items-start gap-2.5">
                <ShieldCheck
                  className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden
                />
                <div className="min-w-0">
                  <p className="text-xs font-medium leading-tight">
                    {title}
                    <span className="ml-1.5 font-mono text-[10.5px] font-normal text-muted-foreground">
                      {scope}
                    </span>
                    {added?.permissions.has(scope) ? <NewMark /> : null}
                  </p>
                  <p className="mt-0.5 text-xs leading-snug text-muted-foreground">{description}</p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <NetworkAccess
        origins={tab.network.allowed_origins}
        userOrigins={tab.network.user_origins}
        reasoning={tab.network.reasoning ?? null}
        added={added}
      />
      <SecretAccess secrets={tab.network.secret_origins} added={added} />
      <CustomTabExecution tab={tab} added={added} />
    </div>
  );
}

/** Where each secret the user enters may be sent. */
function SecretAccess({
  secrets,
  added,
}: {
  secrets: PluginTabSecretOrigin[];
  added?: AddedAccess;
}): React.JSX.Element | null {
  const { t } = useUiTranslation();
  if (secrets.length === 0) return null;
  const describe = ({ label, origin, setting }: PluginTabSecretOrigin): string => {
    if (setting)
      return t(
        "customPages.permissions.secretToUserOrigin",
        "“{{label}}” is sent only to the site you enter in “{{setting}}”",
        { label, setting },
      );
    if (origin)
      return t("customPages.permissions.secretToOrigin", "“{{label}}” is sent only to {{origin}}", {
        label,
        origin,
      });
    return t(
      "customPages.permissions.secretToAny",
      "“{{label}}” can be sent to any of the sites above",
      { label },
    );
  };
  return (
    <div className="flex items-start gap-2.5">
      <KeyRound className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <ul
        className="min-w-0 space-y-1 text-xs leading-snug"
        aria-label={t("customPages.permissions.secrets", "Secrets")}
      >
        {secrets.map((secret) => (
          <li key={secretOriginKey(secret)} className="break-words">
            {describe(secret)}
            {added?.secrets.has(secretOriginKey(secret)) ? <NewMark /> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function NetworkAccess({
  origins,
  userOrigins,
  reasoning,
  added,
}: {
  origins: string[];
  /** The settings that name a site the user chooses (docs/CUSTOM_TABS.md §11.4). */
  userOrigins: string[];
  reasoning: string | null;
  added?: AddedAccess;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  if (origins.length + userOrigins.length === 0) {
    return (
      <p className="flex items-center gap-2.5 text-xs text-muted-foreground">
        <Globe className="size-3.5 shrink-0" aria-hidden />
        {t("customTabs.customTabPermissions.noNetworkAccess", "No network access.")}
      </p>
    );
  }
  return (
    <div className="flex items-start gap-2.5">
      <Globe className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 space-y-1">
        <p className="text-xs font-medium leading-tight">
          {t("customTabs.customTabPermissions.networkThroughCadencr", "Network, through Cadencr")}
        </p>
        <ul
          className="flex flex-wrap gap-1"
          aria-label={t("customTabs.customTabPermissions.allowedSites", "Allowed sites")}
        >
          {origins.map((origin) => (
            <li
              key={origin}
              className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10.5px] text-foreground"
            >
              {origin}
              {added?.origins.has(origin) ? <NewMark /> : null}
            </li>
          ))}
          {userOrigins.map((label) => (
            <li
              key={`user:${label}`}
              className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-foreground"
            >
              {t("customPages.permissions.userOrigin", "The site you enter in “{{label}}”", {
                label,
              })}
              {added?.userOrigins.has(label) ? <NewMark /> : null}
            </li>
          ))}
        </ul>
        {reasoning ? (
          <p className="text-xs leading-snug text-muted-foreground">
            <span className="text-foreground/80">
              {t("customTabs.customTabPermissions.why", "Why:")}{" "}
            </span>
            {reasoning}
          </p>
        ) : null}
      </div>
    </div>
  );
}
