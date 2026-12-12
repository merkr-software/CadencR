import type { ReactElement } from "react";
import { Loader2 } from "lucide-react";
import { useListMeshNodes, type MeshNode } from "@/api/generated";
import { LabeledControl } from "@/components/settings/LabeledControl";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";

/** The select's value for "no preference" (the setting itself stores an empty string). */
const NONE = "none";

interface MachineOption {
  value: string;
  label: string;
}

/**
 * The project's preferred machine (`preferred_machine`): Auto runs its new
 * conversations there while it can take them, and says so when it cannot.
 * A node id, and one value for the project on every paired machine: the
 * service shares a change with the others through the mesh sync.
 */
export function ProjectPreferredMachineSetting({
  value,
  enabled,
  onSave,
}: {
  /** The stored node id; empty or undefined for none. */
  value: string | undefined;
  enabled: boolean;
  onSave: (nodeId: string) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const nodes = useListMeshNodes({ query: { enabled, staleTime: 15_000 } });
  const label = t("project.preferredMachine.label", "Preferred machine");
  const hint = t(
    "project.preferredMachine.sharedHint",
    "Applies on all your machines. Auto starts this project's new conversations on it while it can take them. When it can't, Auto says why and picks another machine.",
  );
  if (nodes.isError) {
    return (
      <p role="alert" className="text-xs text-destructive">
        {apiErrorMessage(
          nodes.error,
          t("project.preferredMachine.loadFailed", "Couldn't load your machines."),
        )}
      </p>
    );
  }
  if (!nodes.data) {
    return (
      <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Loader2 className="size-3 animate-spin" aria-hidden />
        {t("project.preferredMachine.loading", "Loading machines…")}
      </p>
    );
  }
  const current = value || NONE;
  const options = machineOptions(nodes.data, current, t);
  return (
    <LabeledControl label={label} hint={hint}>
      <Select value={current} onValueChange={(next) => onSave(next === NONE ? "" : next)}>
        <SelectTrigger size="sm" className="w-full" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </LabeledControl>
  );
}

/** None, this machine, then the paired machines by name (offline ones marked); an unknown pin last. */
export function machineOptions(
  nodes: readonly MeshNode[],
  current: string,
  t: UiTranslator,
): MachineOption[] {
  const self = nodes.find((node) => node.is_self);
  const peers = nodes.filter((node) => !node.is_self).sort((a, b) => a.name.localeCompare(b.name));
  const options: MachineOption[] = [
    { value: NONE, label: t("project.preferredMachine.none", "No preference") },
  ];
  if (self) {
    options.push({
      value: self.id,
      label: t("project.preferredMachine.thisMachine", "This machine ({{name}})", {
        name: self.name,
      }),
    });
  }
  for (const peer of peers) {
    options.push({
      value: peer.id,
      label: peer.online
        ? peer.name
        : t("project.preferredMachine.offline", "{{name}} (offline)", { name: peer.name }),
    });
  }
  if (!options.some((option) => option.value === current)) {
    options.push({
      value: current,
      label: t("project.preferredMachine.unknown", "A machine no longer paired ({{id}})", {
        id: current.slice(0, 8),
      }),
    });
  }
  return options;
}
