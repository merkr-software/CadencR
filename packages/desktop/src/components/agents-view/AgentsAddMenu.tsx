import { memo, useMemo, useState, type ReactElement } from "react";
import { Loader2Icon, MessageSquarePlusIcon } from "lucide-react";
import type { Project } from "@/api/generated";
import { ProjectBadge } from "@/components/ProjectBadge";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { AgentCardStatusGlyph } from "@/components/UnifiedAgentCardStatus";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import type { AgentFacts } from "@/lib/agents-view/agents-filter";
import { rankAgents } from "@/lib/agents-view/agents-finder";
import { queryTokens, scoreFields } from "@/lib/command-palette/palette-score";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { AgentsData } from "./useAgentsData";

/** Enough to see the recent ones; the field finds the others. */
const MAX_PROJECTS = 4;
const MAX_AGENTS = 8;

interface AgentsAddMenuProps {
  data: AgentsData;
  shown: readonly number[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isCreating: boolean;
  onAdd: (id: number) => void;
  onCreate: (projectId: number) => void;
}

/** Start an agent in a project, or bring one that isn't on screen. */
export const AgentsAddMenu = memo(function AgentsAddMenu({
  open,
  onOpenChange: setOpen,
  isCreating,
  ...menu
}: AgentsAddMenuProps): ReactElement {
  const { t } = useUiTranslation();
  const keys = useShortcutKeys("agents-add");
  const label = t("agents.view.add.label", "Add an agent");
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <ShortcutTooltip label={label} keys={keys} disabled={open}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="titlebar-no-drag size-8 rounded-lg"
            aria-label={label}
            aria-busy={isCreating}
            disabled={isCreating}
          >
            {isCreating ? (
              <Loader2Icon className="size-4 animate-spin" />
            ) : (
              <MessageSquarePlusIcon className="size-4" />
            )}
          </Button>
        </PopoverTrigger>
      </ShortcutTooltip>
      <PopoverContent align="start" className="w-80 p-0">
        <AddMenu {...menu} close={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
});

function AddMenu({
  data,
  shown,
  onAdd,
  onCreate,
  close,
}: Pick<AgentsAddMenuProps, "data" | "shown" | "onAdd" | "onCreate"> & {
  close: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const [query, setQuery] = useState("");
  const projects = useMemo(() => rankProjects(data, query), [data, query]);
  const agents = useMemo(() => agentsToAdd(data, shown, query), [data, query, shown]);
  const pick = (run: () => void) => (): void => {
    close();
    run();
  };
  const search = t("agents.view.add.search", "Search a project or an agent");
  return (
    <Command shouldFilter={false} label={search}>
      <CommandInput
        value={query}
        onValueChange={setQuery}
        placeholder={search}
        className="h-9 text-xs"
      />
      <CommandList className="max-h-96">
        <CommandEmpty className="py-3 text-center text-xs text-muted-foreground">
          {t("agents.view.add.empty", "No project or agent found")}
        </CommandEmpty>
        {projects.length > 0 && (
          <CommandGroup heading={t("agents.view.add.newIn", "New agent in")}>
            {projects.map((project) => (
              <CommandItem
                key={project.id}
                value={`project-${project.id}`}
                onSelect={pick(() => onCreate(project.id))}
                className="text-xs"
              >
                <ProjectBadge projectId={project.id} size="xs" />
                <span className="truncate">{project.name}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {agents.length > 0 && (
          <CommandGroup heading={t("agents.view.add.notOnScreen", "Not on screen")}>
            {agents.map((agent) => (
              <CommandItem
                key={agent.id}
                value={`agent-${agent.id}`}
                onSelect={pick(() => onAdd(agent.id))}
                className="text-xs"
              >
                <AgentCardStatusGlyph state={agent.state} kind={null} />
                <span className="min-w-0 flex-1 truncate">{agent.title}</span>
                <span className="max-w-24 shrink-0 truncate text-muted-foreground">
                  {agent.projectName}
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
    </Command>
  );
}

/** The projects used last come first: conversations are listed by last activity. */
function rankProjects({ facts, projects, projectList }: AgentsData, query: string): Project[] {
  const tokens = queryTokens(query);
  const recent = [...new Set(facts.map((agent) => agent.projectId))];
  const ordered = [
    ...recent.flatMap((id) => projects.get(id) ?? []),
    ...projectList.filter((project) => !recent.includes(project.id)),
  ];
  return ordered
    .filter(({ name }) => tokens.length === 0 || scoreFields(tokens, [{ text: name, weight: 1 }]))
    .slice(0, MAX_PROJECTS);
}

function agentsToAdd(
  { facts }: AgentsData,
  shown: readonly number[],
  query: string,
): readonly AgentFacts[] {
  const tokens = queryTokens(query);
  const off = facts.filter((agent) => !shown.includes(agent.id));
  return tokens.length === 0 ? off.slice(0, MAX_AGENTS) : rankAgents(off, tokens, MAX_AGENTS);
}
