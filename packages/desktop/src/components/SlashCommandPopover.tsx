import { memo, type ReactElement, type ReactNode } from "react";
import { Loader2Icon, SparklesIcon, TerminalIcon } from "lucide-react";
import { CadencrLogo } from "@/components/CadencrLogo";
import { HighlightedText } from "@/components/command-palette/PaletteText";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { isSlashCommandDisabled, type SlashCommandKind } from "@/lib/slash-command";
import {
  ComposerPopover,
  ComposerPopoverGroup,
  ComposerPopoverMeta,
  ComposerPopoverOption,
} from "./composer/ComposerPopover";
import { commandRowId, type CommandGroup, type CommandRow } from "./composer/picker/command-rows";

interface SlashCommandPopoverProps {
  /** Listbox id shared with the editor's combobox ARIA. */
  listId: string;
  query: string;
  items: readonly CommandRow[];
  /** -1 while no command is active. */
  selectedIndex: number;
  onSelect: (row: CommandRow) => void;
  /** Whether the commands query is loading */
  isLoading: boolean;
  /** Why the provider's own commands could not be listed, if they could not. */
  error?: string | null;
  triggerChar?: string;
  /** When true, Cadencr virtual skills (`kind === "cadencr"`) are shown but
   * disabled because a required MCP dependency (project or workspace) is off. */
  cadencrDisabled?: boolean;
  /** Viewport-aware list height; defaults to 300px. */
  maxHeight?: number;
}

const GROUP_LABEL: Record<CommandGroup, (t: UiTranslator) => string> = {
  recent: (t) => t("conversation.composer.slashCommandPopover.recent", "Recent"),
  cadencr: (t) => t("conversation.composer.slashCommandPopover.cadencr", "Cadencr"),
  skill: (t) => t("conversation.composer.slashCommandPopover.skills", "Skills"),
  command: (t) => t("conversation.composer.slashCommandPopover.commands", "Commands"),
};

function disabledReason(t: UiTranslator): string {
  return t(
    "conversation.composer.slashCommandPopover.disabledHint",
    "Enable the project and workspace MCP (Settings → MCP) to use Cadencr orchestration skills.",
  );
}

function SlashCommandIcon({ kind }: { kind: SlashCommandKind }): ReactElement {
  if (kind === "cadencr") return <CadencrLogo className="size-4 shrink-0" />;
  if (kind === "skill")
    return <SparklesIcon className="size-4 shrink-0 text-[var(--chip-violet-fg)]" />;
  return <TerminalIcon className="size-4 shrink-0 text-muted-foreground" />;
}

const SlashCommandItem = memo(function SlashCommandItem({
  listId,
  index,
  row,
  selected,
  disabled,
  showsGroup,
  onSelect,
}: {
  listId: string;
  index: number;
  row: CommandRow;
  selected: boolean;
  disabled: boolean;
  /** Says the row's group after it: the list mixes them. */
  showsGroup: boolean;
  onSelect: (row: CommandRow) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const { command, label, namespace, ranges } = row;
  const description = disabled ? disabledReason(t) : command.description;
  return (
    <ComposerPopoverOption
      listId={listId}
      index={index}
      selected={selected}
      disabled={disabled}
      title={description || undefined}
      onSelect={() => onSelect(row)}
    >
      <SlashCommandIcon kind={command.kind} />
      <span className="composer-picker-name max-w-[60%] shrink-0 truncate font-medium">
        <HighlightedText text={label} ranges={ranges} />
      </span>
      {namespace && (
        <ComposerPopoverMeta className="max-w-[25%] shrink-0">{namespace}</ComposerPopoverMeta>
      )}
      {description && <ComposerPopoverMeta className="flex-1">{description}</ComposerPopoverMeta>}
      {showsGroup && (
        <ComposerPopoverMeta className="ml-auto shrink-0 pl-2 text-[11px]">
          {GROUP_LABEL[command.kind](t)}
        </ComposerPopoverMeta>
      )}
    </ComposerPopoverOption>
  );
});

/** What the row has no room for. Screen readers already get it from the option. */
function CommandDetail({
  row,
  disabled,
  triggerChar,
}: {
  row: CommandRow | undefined;
  disabled: boolean;
  triggerChar: string;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div aria-hidden className="composer-picker-detail">
      {row && (
        <>
          <p className="mb-1.5 break-words font-mono text-foreground">
            {triggerChar}
            {row.command.name}
            {row.command.argumentHint && (
              <span className="text-muted-foreground"> {row.command.argumentHint}</span>
            )}
          </p>
          {disabled && <p className="mb-1.5 text-foreground">{disabledReason(t)}</p>}
          <p className="whitespace-pre-line break-words text-muted-foreground">
            {row.command.description}
          </p>
        </>
      )}
    </div>
  );
}

/** The list reads by group until a query ranks it as one. */
function groupRuns(items: readonly CommandRow[]): { group: CommandGroup; start: number }[] {
  return items.flatMap((row, start) =>
    row.group === items[start - 1]?.group ? [] : [{ group: row.group, start }],
  );
}

export function SlashCommandPopover({
  listId,
  query,
  items,
  selectedIndex,
  onSelect,
  isLoading,
  error,
  triggerChar = "/",
  cadencrDisabled = false,
  maxHeight,
}: SlashCommandPopoverProps): ReactElement {
  const { t } = useUiTranslation();
  const isSearching = query !== "";
  const isDisabled = (row: CommandRow): boolean =>
    isSlashCommandDisabled(row.command, !cadencrDisabled);

  const renderItem = (row: CommandRow, index: number): ReactNode => (
    <SlashCommandItem
      key={commandRowId(row)}
      listId={listId}
      index={index}
      row={row}
      selected={index === selectedIndex}
      disabled={isDisabled(row)}
      showsGroup={isSearching}
      onSelect={onSelect}
    />
  );
  const runs = isSearching ? [] : groupRuns(items);
  const active = items[selectedIndex];
  let status: ReactNode = null;
  if (isLoading) {
    status = (
      <>
        <Loader2Icon className="size-3 animate-spin" />
        {t("conversation.composer.slashCommandPopover.loadingCommands", "Loading commands…")}
      </>
    );
  } else if (items.length === 0 && !error) {
    status = t(
      "conversation.composer.slashCommandPopover.noMatch",
      "No command matches “{{query}}”",
      { query: `${triggerChar}${query}` },
    );
  }

  return (
    <ComposerPopover
      listId={listId}
      label={GROUP_LABEL[triggerChar === "$" ? "skill" : "command"](t)}
      maxHeight={maxHeight}
      selectedIndex={selectedIndex}
      busy={isLoading}
      status={status}
      notice={isLoading ? null : error}
      detail={
        <CommandDetail
          row={active}
          disabled={active !== undefined && isDisabled(active)}
          triggerChar={triggerChar}
        />
      }
    >
      {isSearching
        ? items.map(renderItem)
        : runs.map(({ group, start }, index) => (
            <ComposerPopoverGroup key={group} label={GROUP_LABEL[group](t)}>
              {items
                .slice(start, runs[index + 1]?.start)
                .map((row, offset) => renderItem(row, start + offset))}
            </ComposerPopoverGroup>
          ))}
    </ComposerPopover>
  );
}
