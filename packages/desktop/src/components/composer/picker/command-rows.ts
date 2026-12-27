import type { MatchRange } from "@/lib/command-palette/palette-score";
import type { SlashCommand, SlashCommandKind } from "@/lib/slash-command";

export type CommandGroup = "recent" | SlashCommandKind;

export interface CommandRow {
  command: SlashCommand;
  group: CommandGroup;
  /** The command's own name, without its namespace. */
  label: string;
  /** `anthropic-skills` in `anthropic-skills:docx`; null under the Cadencr logo, which says it. */
  namespace: string | null;
  /** What to emphasise in `label`. */
  ranges: readonly MatchRange[];
  /** The query is in the name, not only in the description. */
  namesCommand: boolean;
}

const MAX_RECENT = 3;
const KIND_ORDER: readonly SlashCommandKind[] = ["cadencr", "skill", "command"];
const DESCRIPTION_RANK = 4;

/** Two providers' catalogs may share a name across kinds, so the name alone is no key. */
export function commandRowId({ command }: CommandRow): string {
  return `${command.kind}:${command.name}`;
}

function matchRank(command: SlashCommand, query: string): number | null {
  const name = command.name.toLowerCase();
  const label = name.slice(name.lastIndexOf(":") + 1);
  if (name === query || label === query) return 0;
  if (name.startsWith(query)) return 1;
  if (label.startsWith(query)) return 2;
  if (name.includes(query)) return 3;
  return command.description.toLowerCase().includes(query) ? DESCRIPTION_RANK : null;
}

function toRow(
  command: SlashCommand,
  group: CommandGroup,
  query: string,
  namesCommand: boolean,
): CommandRow {
  const labelStart = command.name.lastIndexOf(":") + 1;
  const label = command.name.slice(labelStart);
  const inLabel = query === "" ? -1 : label.toLowerCase().indexOf(query);
  const at = inLabel === -1 ? command.name.toLowerCase().indexOf(query) - labelStart : inLabel;
  const end = at + query.length;
  return {
    command,
    group,
    label,
    namespace:
      labelStart === 0 || command.kind === "cadencr" ? null : command.name.slice(0, labelStart - 1),
    ranges: query !== "" && namesCommand && end > 0 ? [[Math.max(0, at), end]] : [],
    namesCommand,
  };
}

/**
 * The `/` list. With no query: what was used last, then every other command by
 * group. With one: a single list, names before descriptions.
 */
export function commandRows(
  commands: readonly SlashCommand[],
  query: string,
  recentNames: readonly string[],
): CommandRow[] {
  const text = query.toLowerCase();
  if (text !== "") {
    return commands
      .flatMap((command) => {
        const rank = matchRank(command, text);
        return rank === null ? [] : [{ command, rank }];
      })
      .toSorted((a, b) => a.rank - b.rank)
      .map(({ command, rank }) => toRow(command, command.kind, text, rank < DESCRIPTION_RANK));
  }
  const recent = recentNames
    .flatMap((name) => commands.find((command) => command.name === name) ?? [])
    .slice(0, MAX_RECENT);
  return [
    ...recent.map((command) => toRow(command, "recent", "", true)),
    ...KIND_ORDER.flatMap((kind) =>
      commands
        .filter((command) => command.kind === kind && !recent.includes(command))
        .map((command) => toRow(command, kind, "", true)),
    ),
  ];
}
