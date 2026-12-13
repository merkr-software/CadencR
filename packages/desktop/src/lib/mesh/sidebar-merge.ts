import type { Feature, Project } from "@/api/generated";
import {
  certificateUrl,
  isMachineReachable,
  type MachineConnection,
} from "@/lib/mesh/machine-state";
import { remoteProjectId, remoteRowId } from "@/lib/mesh/remote-row-ids";
import type { MachineSnapshot, RegistryMachine } from "@/stores/machine-registry-store";

/** A conversation that runs on another machine, as the sidebar shows it. */
export interface RemoteConversation {
  /** Its handle in this client (`remoteRowId`): what lists and lenses key it by. */
  rowId: number;
  uuid: string;
  nodeId: string;
  machineName: string;
  /** Its id and project id on its own machine, for requests to that machine. */
  featureId: number;
  projectId: number;
  /** The project's path on its machine (the conversation's `cwd` there). */
  projectPath: string;
  /**
   * The record the shared row components render: the machine's own, with its
   * ids replaced by this client's handles (`id` = `rowId`, `project_id` = the
   * local project it merged into, else the remote-only project's handle) and
   * nothing that points at other rows of that machine.
   */
  feature: Feature;
  /** Last known: its machine does not answer now. */
  offline: boolean;
}

/** A project only other machines have: one entry per git remote, with each machine's rows. */
export interface RemoteProjectGroup {
  key: string;
  /** Its handle in this client (`remoteProjectId`). */
  projectId: number;
  name: string;
  machineNames: readonly string[];
  conversations: readonly RemoteConversation[];
}

/** A machine that answers nothing and left nothing in this device's cache: one placeholder row. */
export interface MachinePlaceholder {
  nodeId: string;
  name: string;
  /** Why it does not answer: offline, its certificate to accept, or this device refused. */
  connection: MachineConnection;
  /** Where a browser accepts its certificate, when that is what keeps it out of reach. */
  certificateUrl: string | null;
}

export interface MergedRemoteSidebar {
  /** Other machines' conversations in a project this machine also has (same `origin_identity`). */
  byLocalProject: ReadonlyMap<number, readonly RemoteConversation[]>;
  remoteOnlyProjects: readonly RemoteProjectGroup[];
  /** Every remote conversation by its handle. */
  byRowId: ReadonlyMap<number, RemoteConversation>;
  /** Every remote conversation, local projects' and remote-only ones alike. */
  all: readonly RemoteConversation[];
  placeholders: readonly MachinePlaceholder[];
}

export interface RemoteSidebarInput {
  localProjects: readonly Project[];
  peerIds: readonly string[];
  machines: Readonly<Record<string, RegistryMachine>>;
  snapshots: Readonly<Record<string, MachineSnapshot>>;
}

function displayFeature(feature: Feature, rowId: number, projectId: number): Feature {
  return {
    ...feature,
    id: rowId,
    project_id: projectId,
    spawned_by_feature_id: null,
    is_pinned: false,
  };
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Field-by-field: a refetch returns new records, unchanged rows keep theirs. */
function sameConversation(a: RemoteConversation, b: RemoteConversation): boolean {
  if (a.offline !== b.offline || a.machineName !== b.machineName) return false;
  if (a.projectPath !== b.projectPath || a.projectId !== b.projectId) return false;
  const keys = Object.keys(a.feature) as (keyof Feature)[];
  if (keys.length !== Object.keys(b.feature).length) return false;
  return keys.every((key) => sameValue(a.feature[key], b.feature[key]));
}

function groupKey(nodeId: string, project: Project): string {
  const identity = project.origin_identity;
  return identity ? `origin:${identity}` : `machine:${nodeId}:${project.id}`;
}

interface GroupDraft {
  key: string;
  name: string;
  machineNames: string[];
  conversations: RemoteConversation[];
}

/** The sidebar's stand-in for a machine that is out of reach with no rows cached. */
function placeholder(nodeId: string, machine: RegistryMachine): MachinePlaceholder {
  return {
    nodeId,
    name: machine.name,
    connection: machine.connection,
    certificateUrl: machine.connection === "cert_untrusted" ? certificateUrl(machine) : null,
  };
}

/** Add a conversation of a project only other machines have to that project's entry. */
function addToGroup(
  groups: Map<string, GroupDraft>,
  key: string,
  projectName: string,
  machineName: string,
  conversation: RemoteConversation,
): void {
  const group = groups.get(key) ?? { key, name: projectName, machineNames: [], conversations: [] };
  if (!group.machineNames.includes(machineName)) group.machineNames.push(machineName);
  group.conversations.push(conversation);
  groups.set(key, group);
}

/**
 * Merge the other machines' projects and conversations into the sidebar's: a
 * project several machines have (same `origin_identity`) is one entry with
 * each machine's rows; a project only other machines have gets its own entry.
 * Conversations are known by uuid, never by their machine's row id. A machine
 * that does not answer keeps its last known rows, marked offline; with none
 * cached it is a single placeholder. `previous` lends unchanged conversations
 * their old objects, so only changed rows re-render.
 */
export function mergeRemoteSidebar(
  input: RemoteSidebarInput,
  previous?: MergedRemoteSidebar,
): MergedRemoteSidebar {
  const localByIdentity = new Map<string, number>();
  for (const project of input.localProjects) {
    if (project.origin_identity) localByIdentity.set(project.origin_identity, project.id);
  }
  const byLocalProject = new Map<number, RemoteConversation[]>();
  const groups = new Map<string, GroupDraft>();
  const byRowId = new Map<number, RemoteConversation>();
  const all: RemoteConversation[] = [];
  const placeholders: MachinePlaceholder[] = [];
  for (const nodeId of input.peerIds) {
    const machine = input.machines[nodeId];
    if (!machine) continue;
    const snapshot = input.snapshots[nodeId];
    if (!snapshot) {
      if (!isMachineReachable(machine.connection)) placeholders.push(placeholder(nodeId, machine));
      continue;
    }
    const offline = !isMachineReachable(machine.connection);
    const projects = new Map(snapshot.projects.map((project) => [project.id, project]));
    for (const remote of snapshot.features) {
      const project = projects.get(remote.project_id);
      if (!project || remote.status !== "active") continue;
      const localId = project.origin_identity
        ? localByIdentity.get(project.origin_identity)
        : undefined;
      const key = groupKey(nodeId, project);
      const projectId = localId ?? remoteProjectId(key);
      const rowId = remoteRowId(remote.uuid);
      const draft: RemoteConversation = {
        rowId,
        uuid: remote.uuid,
        nodeId,
        machineName: machine.name,
        featureId: remote.id,
        projectId: remote.project_id,
        projectPath: project.path,
        feature: displayFeature(remote, rowId, projectId),
        offline,
      };
      const kept = previous?.byRowId.get(rowId);
      const conversation = kept && sameConversation(kept, draft) ? kept : draft;
      byRowId.set(rowId, conversation);
      all.push(conversation);
      if (localId !== undefined) {
        const rows = byLocalProject.get(localId) ?? [];
        rows.push(conversation);
        byLocalProject.set(localId, rows);
        continue;
      }
      addToGroup(groups, key, project.name, machine.name, conversation);
    }
  }
  const sameAll = previous !== undefined && sameRows(previous.all, all);
  return {
    byLocalProject: stableLists(byLocalProject, previous?.byLocalProject),
    remoteOnlyProjects: stableGroups([...groups.values()], previous?.remoteOnlyProjects),
    byRowId: sameAll ? previous.byRowId : byRowId,
    all: sameAll ? previous.all : all,
    placeholders,
  };
}

function sameRows(
  a: readonly RemoteConversation[] | undefined,
  b: readonly RemoteConversation[],
): boolean {
  return a?.length === b.length && a.every((row, index) => row === b[index]);
}

/** A remote-only project keeps its entry when its name, machines and rows did not change. */
function stableGroups(
  drafts: readonly GroupDraft[],
  previous: readonly RemoteProjectGroup[] | undefined,
): readonly RemoteProjectGroup[] {
  const byKey = new Map(previous?.map((group) => [group.key, group]));
  const next = drafts.map((draft): RemoteProjectGroup => {
    const old = byKey.get(draft.key);
    const same =
      old !== undefined &&
      old.name === draft.name &&
      old.machineNames.join("\n") === draft.machineNames.join("\n") &&
      sameRows(old.conversations, draft.conversations);
    return same ? old : { ...draft, projectId: remoteProjectId(draft.key) };
  });
  const unchanged =
    previous !== undefined &&
    previous.length === next.length &&
    previous.every((group, index) => group === next[index]);
  return unchanged ? previous : next;
}

/** A project's list keeps its identity when its rows did not change. */
function stableLists(
  next: Map<number, RemoteConversation[]>,
  previous: ReadonlyMap<number, readonly RemoteConversation[]> | undefined,
): ReadonlyMap<number, readonly RemoteConversation[]> {
  if (!previous) return next;
  const out = new Map<number, readonly RemoteConversation[]>();
  for (const [projectId, rows] of next) {
    const old = previous.get(projectId);
    out.set(projectId, old && sameRows(old, rows) ? old : rows);
  }
  return out;
}
