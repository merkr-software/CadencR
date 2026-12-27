import { useUiTranslation } from "@/lib/i18n/ui";
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, XCircle } from "lucide-react";
import {
  useGetProjectPublicationReadiness,
  type PublicationReadinessResponse,
} from "@/api/generated";
import { Button } from "@/components/ui/button";
import { SettingsGroup } from "@/components/settings/SettingsGroup";
import { cn } from "@/lib/utils";
import { apiErrorMessage } from "@/lib/api-errors";
import {
  readinessCheckLabel,
  readinessDescription,
  readinessSummary,
  readinessTitle,
  type PublicationKind,
} from "./publication-readiness-copy";

export function ProviderPublicationPreparation({
  projectId,
  enabled,
  pluginKind = "provider",
}: {
  projectId: number;
  enabled: boolean;
  pluginKind?: PublicationKind;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const readiness = useGetProjectPublicationReadiness(projectId, {
    query: { enabled },
  });

  return (
    <SettingsGroup
      title={readinessTitle(pluginKind, t)}
      description={readinessDescription(pluginKind, t)}
      action={
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={readiness.isLoading || readiness.isRefetching}
          onClick={() => void readiness.refetch()}
        >
          {readiness.isRefetching ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
          ) : (
            <RefreshCw className="size-3.5" aria-hidden />
          )}
          {t("marketplace.publication.readiness.refresh", "Refresh checks")}
        </Button>
      }
    >
      <div className="space-y-4 p-5 phone:p-4" aria-live="polite">
        <p className="text-xs text-muted-foreground">
          {t(
            "marketplace.publication.readiness.readOnlyChecks",
            "Cadencr checks the current files without changing the repository or contacting GitHub.",
          )}
        </p>

        {readiness.isLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            {t("marketplace.publication.readiness.checking", "Checking local prerequisites…")}
          </div>
        ) : readiness.isError ? (
          <div
            className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
            role="alert"
          >
            {t(
              "marketplace.publication.readiness.checkFailed",
              "Could not check local prerequisites: {{error}}",
              {
                error: apiErrorMessage(readiness.error, t("common.unknownError", "Unknown error")),
              },
            )}
          </div>
        ) : readiness.data ? (
          <ReadinessResult readiness={readiness.data} pluginKind={pluginKind} />
        ) : null}
      </div>
    </SettingsGroup>
  );
}

function ReadinessResult({
  readiness,
  pluginKind,
}: {
  readiness: PublicationReadinessResponse;
  pluginKind: PublicationKind;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const prepared = readiness.local_preparation === "prepared";
  const hasWarnings = readiness.checks.some((check) => check.status === "warning");
  const allPass = prepared && !hasWarnings;
  const statusLabels = {
    pass: t("marketplace.publication.readiness.checkPassed", "pass"),
    warning: t("marketplace.publication.readiness.checkWarning", "warning"),
    fail: t("marketplace.publication.readiness.checkFailedStatus", "fail"),
  };

  return (
    <div className="space-y-3">
      <div
        className={cn(
          "flex items-start gap-2 rounded-lg border p-3 text-sm",
          allPass
            ? "border-[var(--acc-green)]/30 bg-[var(--acc-green)]/5 text-[var(--acc-green)]"
            : "border-[var(--acc-orange)]/30 bg-[var(--acc-orange)]/5 text-[var(--acc-orange)]",
        )}
        role="status"
      >
        {allPass ? (
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />
        ) : (
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
        )}
        <div>
          <p className="font-medium">
            {allPass
              ? t(
                  "marketplace.publication.readiness.checksPass",
                  "All local preparation checks pass",
                )
              : prepared
                ? t(
                    "marketplace.publication.readiness.noBlockingIssues",
                    "No blocking local issues found",
                  )
                : t("marketplace.publication.readiness.blocked", "Local preparation is blocked")}
          </p>
          <p className="mt-0.5 text-xs opacity-90">{readinessSummary(pluginKind, prepared, t)}</p>
        </div>
      </div>

      <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
        {readiness.checks.map((check) => {
          const Icon =
            check.status === "pass"
              ? CheckCircle2
              : check.status === "fail"
                ? XCircle
                : AlertTriangle;
          return (
            <li key={check.id} className="flex items-start gap-3 px-3 py-2.5">
              <Icon
                className={cn(
                  "mt-0.5 size-4 shrink-0",
                  check.status === "pass" && "text-[var(--acc-green)]",
                  check.status === "warning" && "text-[var(--acc-orange)]",
                  check.status === "fail" && "text-[var(--acc-red)]",
                )}
                aria-hidden
              />
              <div className="min-w-0">
                <p className="text-sm font-medium">
                  <span className="sr-only">
                    {t("marketplace.publication.readiness.statusPrefix", "{{status}}: ", {
                      status: statusLabels[check.status],
                    })}
                  </span>
                  {readinessCheckLabel(check, t)}
                </p>
                <p className="text-xs text-muted-foreground">{check.detail}</p>
              </div>
            </li>
          );
        })}
      </ul>

      <p className="text-[11px] text-muted-foreground">
        {t(
          "marketplace.publication.readiness.checksScope",
          "Passing these checks does not mean the plugin is published or fully release-ready.",
        )}
      </p>
    </div>
  );
}
