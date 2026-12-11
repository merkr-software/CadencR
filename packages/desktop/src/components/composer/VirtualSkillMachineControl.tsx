import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { useMemo, useRef, useState, type ReactElement } from "react";
import { CheckIcon, ChevronDownIcon, Loader2Icon, MonitorIcon } from "lucide-react";
import { useListMeshNodes } from "@/api/generated";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { apiErrorMessage } from "@/lib/api-errors";
import { cn } from "@/lib/utils";
import {
  skillMachineOptions,
  type SkillMachineOption,
  type SkillMachineProviderGap,
} from "@/lib/virtual-skill-machines";

export type SkillMachines =
  | { status: "loading" }
  | { status: "error"; error: unknown }
  | { status: "ready"; options: SkillMachineOption[]; refresh: () => void };

/**
 * The machines of the mesh, ordered for the skill wizard, with what each says
 * about the pinned provider. Refreshed when the picker opens: a peer's online
 * state changes while the wizard sits there.
 */
export function useSkillMachines(enabled: boolean, providerId: string | undefined): SkillMachines {
  const query = useListMeshNodes({ query: { enabled, staleTime: 30_000 } });
  const { data, error, isError, refetch } = query;
  return useMemo((): SkillMachines => {
    if (isError) return { status: "error", error };
    if (!data) return { status: "loading" };
    const refresh = (): void => void refetch();
    return { status: "ready", options: skillMachineOptions(data, providerId), refresh };
  }, [data, error, isError, providerId, refetch]);
}

/**
 * Which machine of the mesh runs the spawned session: this one first, then the
 * peers. Hidden while the mesh holds no other machine.
 */
export function SkillMachineControl({
  machines,
  value,
  onChange,
}: {
  machines: SkillMachines;
  /** The chosen peer's node id; `undefined`: this machine. */
  value: string | undefined;
  onChange: (machine: string | undefined) => void;
}): ReactElement | null {
  const { t } = useUiTranslation();
  if (machines.status === "loading") {
    return (
      <span data-composer-group className="flex items-center" role="status">
        <span className="composer-instrument gap-1.5 text-muted-foreground">
          <Loader2Icon className="size-3.5 animate-spin" aria-hidden />
          {t("conversation.composer.virtualSkillMachine.loading", "Loading machines…")}
        </span>
      </span>
    );
  }
  if (machines.status === "error") {
    return (
      <p data-composer-group className="px-1 text-[11px] text-destructive" role="alert">
        {apiErrorMessage(
          machines.error,
          t("conversation.composer.virtualSkillMachine.loadFailed", "Could not load the machines."),
        )}
      </p>
    );
  }
  if (machines.options.length < 2 && value === undefined) return null;
  return (
    <span data-composer-group className="flex min-w-0 items-center">
      <MachinePicker
        options={machines.options}
        value={value}
        onChange={onChange}
        onOpen={machines.refresh}
      />
    </span>
  );
}

function MachinePicker({
  options,
  value,
  onChange,
  onOpen,
}: {
  options: SkillMachineOption[];
  value: string | undefined;
  onChange: (machine: string | undefined) => void;
  onOpen: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const selected = value === undefined ? options.find((option) => option.isSelf) : undefined;
  const label = value === undefined ? thisMachine(t) : machineName(options, value);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) onOpen();
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          className="composer-instrument max-w-[12rem] min-w-0 gap-1.5 text-foreground"
          aria-label={t(
            "conversation.composer.virtualSkillMachine.runsOn",
            "Runs on: {{machine}}",
            {
              machine: label,
            },
          )}
          title={selected ? selected.name : label}
        >
          <MonitorIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate">{label}</span>
          <ChevronDownIcon className="size-3 shrink-0 opacity-50" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        className="w-72 max-w-[calc(100vw-1rem)] overflow-hidden p-0"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          window.setTimeout(() => inputRef.current?.focus(), 0);
        }}
      >
        <Command label={t("conversation.composer.virtualSkillMachine.search", "Search machines")}>
          <CommandInput
            ref={inputRef}
            aria-label={t("conversation.composer.virtualSkillMachine.search", "Search machines")}
            placeholder={t(
              "conversation.composer.virtualSkillMachine.searchPlaceholder",
              "Search machines…",
            )}
            className="h-9 text-xs"
          />
          <CommandList className="max-h-64">
            <CommandEmpty className="py-3 text-center text-xs">
              {t("conversation.composer.virtualSkillMachine.noMatch", "No matching machine.")}
            </CommandEmpty>
            <CommandGroup
              heading={t("conversation.composer.virtualSkillMachine.runsOnHeading", "Runs on")}
            >
              {options.map((option) => (
                <MachineItem
                  key={option.id}
                  option={option}
                  selected={option.isSelf ? value === undefined : option.id === value}
                  onSelect={() => {
                    onChange(option.isSelf ? undefined : option.id);
                    setOpen(false);
                  }}
                />
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function MachineItem({
  option,
  selected,
  onSelect,
}: {
  option: SkillMachineOption;
  selected: boolean;
  onSelect: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const status = option.isSelf
    ? thisMachine(t)
    : option.unavailable
      ? unavailableLabel(t, option.unavailable)
      : null;
  return (
    <CommandItem
      value={option.id}
      keywords={[option.name]}
      disabled={option.unavailable !== null}
      onSelect={onSelect}
      className="items-start gap-2 text-xs"
    >
      <MonitorIcon className="mt-0.5 size-3.5 text-muted-foreground" aria-hidden />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cn("truncate", selected && "font-medium")}>
          {option.name}
          {status && <span className="ml-1.5 text-muted-foreground">{status}</span>}
        </span>
        {option.providerGap && (
          <span className="text-[11px] text-[var(--acc-yellow)]">
            {providerGapLabel(t, option.providerGap)}
          </span>
        )}
      </span>
      {selected && <CheckIcon className="mt-0.5 size-3.5 text-primary" aria-hidden />}
    </CommandItem>
  );
}

/**
 * One line under the strip once a peer is chosen: the pinned provider would
 * not run there, and a workflow that waits on the reply reads it itself.
 */
export function SkillMachineHint({
  machines,
  value,
  awaitsReply,
}: {
  machines: SkillMachines;
  value: string | undefined;
  awaitsReply: boolean;
}): ReactElement | null {
  const { t } = useUiTranslation();
  if (value === undefined || machines.status !== "ready") return null;
  const option = machines.options.find((entry) => entry.id === value);
  const machine = option?.name ?? value;
  const warning = selectedMachineWarning(t, option, machine);
  if (!warning && !awaitsReply) return null;
  return (
    <div className="flex flex-col gap-0.5 pl-6 text-[11px] leading-[1.5]">
      {warning && (
        <p className="text-[var(--acc-yellow)]" role="status">
          {warning}
        </p>
      )}
      {awaitsReply && (
        <p className="text-muted-foreground">
          {t(
            "conversation.composer.virtualSkillMachine.replyStaysThere",
            "The reply does not come back from {{machine}} by itself: the agent reads it there before reporting.",
            { machine },
          )}
        </p>
      )}
    </div>
  );
}

/** Why the chosen machine would not run the session as configured, if it would not. */
function selectedMachineWarning(
  t: UiTranslator,
  option: SkillMachineOption | undefined,
  machine: string,
): string | null {
  if (!option) {
    return t(
      "conversation.composer.virtualSkillMachine.notInMesh",
      "{{machine}} is no longer one of your machines.",
      { machine },
    );
  }
  if (option.unavailable) {
    return t(
      "conversation.composer.virtualSkillMachine.cannotTakeIt",
      "{{machine}} cannot take the session right now ({{status}}).",
      { machine, status: unavailableLabel(t, option.unavailable) },
    );
  }
  return option.providerGap ? providerGapOn(t, option.providerGap, machine) : null;
}

function thisMachine(t: UiTranslator): string {
  return t("conversation.composer.virtualSkillMachine.thisMachine", "This machine");
}

function machineName(options: SkillMachineOption[], id: string): string {
  return options.find((option) => option.id === id)?.name ?? id;
}

function unavailableLabel(t: UiTranslator, reason: NonNullable<SkillMachineOption["unavailable"]>) {
  switch (reason) {
    case "offline":
      return t("conversation.composer.virtualSkillMachine.offline", "offline");
    case "unpaired":
      return t("conversation.composer.virtualSkillMachine.unpaired", "not paired");
    case "cannotRun":
      return t("conversation.composer.virtualSkillMachine.cannotRun", "cannot run sessions");
  }
}

function providerGapLabel(t: UiTranslator, gap: SkillMachineProviderGap): string {
  return gap.reason === "notInstalled"
    ? t("conversation.composer.virtualSkillMachine.providerMissing", "{{provider}} not installed", {
        provider: gap.label,
      })
    : t("conversation.composer.virtualSkillMachine.providerSignedOut", "{{provider}} signed out", {
        provider: gap.label,
      });
}

function providerGapOn(t: UiTranslator, gap: SkillMachineProviderGap, machine: string): string {
  return gap.reason === "notInstalled"
    ? t(
        "conversation.composer.virtualSkillMachine.providerMissingOn",
        "{{provider}} is not installed on {{machine}}.",
        { provider: gap.label, machine },
      )
    : t(
        "conversation.composer.virtualSkillMachine.providerSignedOutOn",
        "{{provider}} is signed out on {{machine}}.",
        { provider: gap.label, machine },
      );
}
