import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { useRef, useState, type ReactElement } from "react";
import { CheckIcon, ChevronDownIcon, Loader2Icon, MonitorIcon, MonitorCogIcon } from "lucide-react";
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
import { autoDetail, autoLabel } from "@/components/launch-machine/launch-auto-text";
import type { PlacementState } from "@/hooks/usePlacement";
import { entryLineOf, exclusionsLineOf } from "@/lib/mesh/placement";
import { AUTO_MACHINE } from "@/lib/virtual-skill-config";
import { isSkillMachineDisabled, type SkillMachineOption } from "@/lib/virtual-skill-machines";
import { providerGapLabel, unavailableLabel } from "./SkillMachineHint";
import type { SkillMachines } from "./useSkillMachines";

export { SkillMachineHint } from "./SkillMachineHint";
export { useSkillMachines } from "./useSkillMachines";

/**
 * Which machine of the mesh runs the spawned session: Auto (with a project),
 * then the machines in Auto's order, each excluded one disabled with why.
 * Hidden while the mesh holds no other machine.
 */
export function SkillMachineControl({
  machines,
  value,
  onChange,
}: {
  machines: SkillMachines;
  /** The chosen peer's node id; `undefined`: this machine; `AUTO_MACHINE`: Auto. */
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
        auto={machines.autoOffered ? machines.placement : null}
        value={value}
        onChange={onChange}
        onOpen={machines.refresh}
      />
    </span>
  );
}

function MachinePicker({
  options,
  auto,
  value,
  onChange,
  onOpen,
}: {
  options: SkillMachineOption[];
  /** Auto's state, `null` when Auto is not offered. */
  auto: PlacementState | null;
  value: string | undefined;
  onChange: (machine: string | undefined) => void;
  onOpen: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const isAuto = value === AUTO_MACHINE;
  const selected = value === undefined ? options.find((option) => option.isSelf) : undefined;
  const label =
    isAuto && auto
      ? autoLabel(auto, t)
      : value === undefined
        ? thisMachine(t)
        : machineName(options, value);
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
          {isAuto ? (
            <MonitorCogIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          ) : (
            <MonitorIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          )}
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
          <MachineList
            options={options}
            auto={auto}
            value={value}
            onPick={(machine) => {
              onChange(machine);
              setOpen(false);
            }}
          />
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function MachineList({
  options,
  auto,
  value,
  onPick,
}: {
  options: SkillMachineOption[];
  auto: PlacementState | null;
  value: string | undefined;
  onPick: (machine: string | undefined) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <CommandList className="max-h-64">
      <CommandEmpty className="py-3 text-center text-xs">
        {t("conversation.composer.virtualSkillMachine.noMatch", "No matching machine.")}
      </CommandEmpty>
      <CommandGroup
        heading={t("conversation.composer.virtualSkillMachine.runsOnHeading", "Runs on")}
      >
        {auto && (
          <AutoItem
            state={auto}
            selected={value === AUTO_MACHINE}
            onSelect={() => onPick(AUTO_MACHINE)}
          />
        )}
        {options.map((option) => (
          <MachineItem
            key={option.id}
            option={option}
            selected={option.isSelf ? value === undefined : option.id === value}
            onSelect={() => onPick(option.isSelf ? undefined : option.id)}
          />
        ))}
      </CommandGroup>
    </CommandList>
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
  const excluded = option.exclusions.length > 0;
  const status = option.isSelf
    ? thisMachine(t)
    : option.unavailable && unavailableLabel(t, option.unavailable);
  // Auto's exclusions warn (the pick stays possible); else a provider gap.
  // An unavailable peer's status already says why.
  const warning = option.unavailable
    ? null
    : excluded
      ? exclusionsLineOf(option.exclusions, t)
      : option.providerGap && providerGapLabel(t, option.providerGap);
  const reasons = excluded ? "" : entryLineOf(option.reasons, t);
  return (
    <CommandItem
      value={option.id}
      keywords={[option.name]}
      disabled={isSkillMachineDisabled(option)}
      onSelect={onSelect}
      className="items-start gap-2 text-xs"
    >
      <MonitorIcon className="mt-0.5 size-3.5 text-muted-foreground" aria-hidden />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cn("truncate", selected && "font-medium")}>
          {option.name}
          {status && <span className="ml-1.5 text-muted-foreground">{status}</span>}
        </span>
        {warning && <span className="text-[11px] text-[var(--acc-yellow)]">{warning}</span>}
        {reasons && <span className="text-[11px] text-muted-foreground">{reasons}</span>}
      </span>
      {selected && <CheckIcon className="mt-0.5 size-3.5 text-primary" aria-hidden />}
    </CommandItem>
  );
}

/** Auto: the placement service chooses when the prompt is sent; its current choice below. */
function AutoItem({
  state,
  selected,
  onSelect,
}: {
  state: PlacementState;
  selected: boolean;
  onSelect: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const auto = t("mesh.placement.auto", "Auto");
  return (
    <CommandItem
      value={AUTO_MACHINE}
      keywords={[auto]}
      onSelect={onSelect}
      className="items-start gap-2 text-xs"
    >
      <MonitorCogIcon className="mt-0.5 size-3.5 text-muted-foreground" aria-hidden />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cn("truncate", selected && "font-medium")}>{auto}</span>
        <span data-skill-auto-detail={state.status} className="text-[11px] text-muted-foreground">
          {autoDetail(state, t)}
        </span>
      </span>
      {selected && <CheckIcon className="mt-0.5 size-3.5 text-primary" aria-hidden />}
    </CommandItem>
  );
}

function thisMachine(t: UiTranslator): string {
  return t("conversation.composer.virtualSkillMachine.thisMachine", "This machine");
}

function machineName(options: SkillMachineOption[], id: string): string {
  return options.find((option) => option.id === id)?.name ?? id;
}
