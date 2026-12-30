import { memo, type ReactElement, type ReactNode } from "react";
import { Check, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ImportSource } from "@/hooks/useImportSources";
import { useUiTranslation } from "@/lib/i18n/ui";
import { isImportable } from "@/lib/imports/import-candidates";
import { ProviderIcon, useProviderMetadata } from "@/lib/provider-icons";
import { cn } from "@/lib/utils";

interface ImportSourceGridProps {
  sources: readonly ImportSource[];
  /** The agent the list is narrowed to. */
  active: string | null;
  onPick: (provider: string | null) => void;
  onRetry: (provider: string) => void;
}

/** Every agent, with what it has for this project in words. Picking one narrows the list to it. */
export const ImportSourceGrid = memo(function ImportSourceGrid({
  sources,
  active,
  onPick,
  onRetry,
}: ImportSourceGridProps): ReactElement {
  return (
    <div className="@container">
      <ul className="grid gap-px bg-border/60 @lg:grid-cols-2">
        {sources.map((source) => (
          <li
            key={source.provider}
            className="flex bg-[var(--surface-sunken)] @lg:last:odd:col-span-2"
          >
            <ImportSourceCell
              source={source}
              active={active === source.provider}
              onPick={onPick}
              onRetry={onRetry}
            />
          </li>
        ))}
      </ul>
    </div>
  );
});

const CELL_CLASS = "flex min-h-14 w-full min-w-0 items-center gap-3 px-5 py-2.5 phone:px-4";

function ImportSourceCell({
  source,
  active,
  onPick,
  onRetry,
}: {
  source: ImportSource;
  active: boolean;
  onPick: (provider: string | null) => void;
  onRetry: (provider: string) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const { provider, state } = source;
  const label = useProviderMetadata(provider)?.label ?? provider;
  const identity = (
    <SourceIdentity
      provider={provider}
      label={label}
      dimmed={state === "unsupported"}
      isError={state === "error"}
    >
      <SourceStatus source={source} />
    </SourceIdentity>
  );
  if (state === "ready" && source.candidates.length > 0) {
    return (
      <button
        type="button"
        aria-pressed={active}
        onClick={() => onPick(active ? null : provider)}
        className={cn(
          CELL_CLASS,
          "text-left outline-none transition-colors duration-100 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
          active ? "bg-accent" : "hover:bg-accent/40",
        )}
      >
        {identity}
        {active ? <Check className="size-4 shrink-0 text-primary" aria-hidden /> : null}
      </button>
    );
  }
  return (
    <div className={CELL_CLASS}>
      {identity}
      {state === "error" ? (
        <Button
          variant="raised"
          size="sm"
          className="phone:h-11"
          aria-label={t("conversation.import.retryAgent", "Retry {{agent}}", { agent: label })}
          onClick={() => onRetry(provider)}
        >
          {t("conversation.import.retry", "Retry")}
        </Button>
      ) : null}
    </div>
  );
}

function SourceIdentity({
  provider,
  label,
  dimmed,
  isError,
  children,
}: {
  provider: string;
  label: string;
  dimmed: boolean;
  isError: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <>
      <span aria-hidden className={cn("shrink-0", dimmed && "opacity-40 grayscale")}>
        <ProviderIcon providerId={provider} alt="" className="size-5 rounded-sm" />
      </span>
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block truncate text-[13px] leading-5 font-medium",
            dimmed && "text-muted-foreground",
          )}
        >
          {label}
        </span>
        <span
          role={isError ? "alert" : undefined}
          className={cn(
            "block text-xs leading-4 break-words tabular-nums",
            isError ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {children}
        </span>
      </span>
    </>
  );
}

function SourceStatus({ source }: { source: ImportSource }): ReactElement {
  const { t } = useUiTranslation();
  switch (source.state) {
    case "loading":
      return (
        <span role="status" className="flex items-center gap-1.5">
          <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden />
          {t("conversation.import.looking", "Looking for conversations…")}
        </span>
      );
    case "unsupported":
      return (
        <>
          {t(
            "conversation.import.unsupported",
            "This plugin doesn't support importing conversations",
          )}
        </>
      );
    case "error":
      return (
        <>
          {source.message ??
            t("conversation.import.checkFailed", "Couldn't look for its conversations")}
        </>
      );
    case "ready": {
      const count = source.candidates.filter(isImportable).length;
      if (count > 0) {
        return (
          <>
            {t("conversation.import.conversationCount", {
              count,
              defaultValue_one: "{{count}} conversation",
              defaultValue_other: "{{count}} conversations",
            })}
          </>
        );
      }
      return source.candidates.length > 0 ? (
        <>{t("conversation.import.allImported", "Everything is already imported")}</>
      ) : (
        <>{t("conversation.import.noneFound", "No conversation found")}</>
      );
    }
  }
}
