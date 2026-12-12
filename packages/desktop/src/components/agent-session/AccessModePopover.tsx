import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { useMemo, useState } from "react";
import { displayProviderAccessMode, providerAccessModeConfig } from "@/lib/provider-access-modes";
import { CheckIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { AccessMode } from "@/types/access-mode";
import type { RuntimeProviderAccessModeOption } from "@/api/agentRuntime";
import { getAccessModeDefinition } from "./meta-bar-codex-modes";
import { META_BAR_CHIP } from "./meta-bar-chip-styles";
import { useCatalogProviderMetadata } from "@/hooks/useCatalogProviderMetadata";

interface AccessModePopoverProps {
  mode: AccessMode;
  selectedMode?: AccessMode;
  isPending?: boolean;
  onChange: (mode: AccessMode) => void;
  providerId?: string;
  options: readonly RuntimeProviderAccessModeOption[];
  /** What picking a mode here does. Defaults to the live-session wording; the
   *  schedule editor pins a mode for one rule instead of changing a running
   *  conversation and its provider default. */
  description?: string;
  /** Badge beside the current mode, for the same reason. */
  selectedHint?: string;
  /** `instrument`: the composer card's instrument row — neutral ink, colored icon. */
  variant?: "chip" | "instrument";
}

export function AccessModePopover({
  mode,
  selectedMode = mode,
  isPending = false,
  onChange,
  providerId,
  options,
  description,
  selectedHint,
  variant = "chip",
}: AccessModePopoverProps): React.JSX.Element | null {
  const { t } = useUiTranslation();
  const [open, setOpen] = useState(false);
  const providerConfig = useAccessConfig(providerId, options);
  const displayedOptions = useMemo(
    () => options.map((option) => displayProviderAccessMode(providerId, option, t)),
    [options, providerId, t],
  );
  const activeMode = getAccessModeDefinition(mode);
  if (!activeMode || !providerConfig) return null;
  const activeCopy = displayedOptions.find((option) => option.id === mode) ?? activeMode;
  const activeDescription = activeCopy.description ?? activeMode.description;
  const triggerLabel = accessModeLabel(
    t,
    providerConfig.providerLabel,
    activeCopy.label,
    activeDescription,
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={activeDescription}
          aria-label={triggerLabel}
          className={
            variant === "instrument"
              ? "composer-instrument gap-1.5 text-foreground/85"
              : cn(META_BAR_CHIP, activeMode.chipClass)
          }
        >
          <activeMode.icon
            className={variant === "instrument" ? cn("size-3.5", activeMode.textClass) : "size-3"}
          />
          {activeCopy.label}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="top"
        className="w-[360px] space-y-3 p-3 text-xs"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <AccessModeHeading
          provider={providerConfig.providerLabel}
          mode={activeCopy.label}
          description={description}
        />
        <div className="space-y-1.5">
          {displayedOptions.map((copy) => {
            const option = getAccessModeDefinition(copy.id);
            if (!option) return null;
            const selected = copy.id === selectedMode;
            return (
              <button
                key={copy.id}
                type="button"
                onClick={() => {
                  onChange(copy.id);
                  setOpen(false);
                }}
                disabled={isPending}
                className={cn(
                  "flex w-full items-start gap-2 rounded-md border border-transparent p-2 text-left transition-colors hover:border-border hover:bg-muted/50",
                  selected && "border-border bg-muted/60",
                  isPending && "cursor-wait opacity-60",
                )}
                aria-pressed={selected}
              >
                <option.icon className={cn("mt-0.5 size-3.5 shrink-0", option.textClass)} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 font-medium text-foreground">
                    {copy.label}
                    {selected && <SelectedModeBadge hint={selectedHint} />}
                  </span>
                  {copy.description && (
                    <span className="mt-0.5 block leading-relaxed text-muted-foreground">
                      {copy.description}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function useAccessConfig(
  providerId: string | undefined,
  options: AccessModePopoverProps["options"],
) {
  // Identity is provider-wide. Choices are scoped to this conversation.
  const label = useCatalogProviderMetadata(providerId)?.label ?? providerId;
  return providerAccessModeConfig(providerId, label ? { label, accessModes: options } : null);
}

function SelectedModeBadge({ hint }: { hint?: string }) {
  const { t } = useUiTranslation();
  return (
    <>
      <CheckIcon className="size-3 text-[var(--acc-green)]" />
      <span className="text-[10px] font-normal text-muted-foreground">
        {hint ?? t("conversation.stream.accessModePopover.newDefault", "New default")}
      </span>
    </>
  );
}

function AccessModeHeading({
  provider,
  mode,
  description,
}: {
  provider: string;
  mode: string;
  description?: string;
}) {
  const { t } = useUiTranslation();
  return (
    <div>
      <div className="text-sm font-semibold">
        {t("conversation.stream.accessModePopover.heading", "{{provider}} access mode", {
          provider,
        })}
      </div>
      <p className="mt-1 text-muted-foreground">
        {description ??
          t(
            "conversation.stream.accessModePopover.changeDefault",
            "This conversation is using {{mode}}. Pick a mode below to switch it for this conversation and set the default for new {{provider}} conversations.",
            {
              mode,
              provider,
            },
          )}
      </p>
    </div>
  );
}

function accessModeLabel(
  t: UiTranslator,
  provider: string,
  mode: string,
  description: string,
): string {
  return t(
    "conversation.stream.accessModePopover.accessMode",
    "{{provider}} access mode: {{mode}}. {{description}}",
    { provider, mode, description },
  );
}
