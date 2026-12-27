import { describe, expect, it } from "vitest";
import type { Feature, Project } from "@/api/generated";
import type { MachineConnection } from "@/lib/mesh/machine-state";
import type { MachineSnapshot, RegistryMachine } from "@/stores/machine-registry-store";
import { isRemoteRowId, remoteRowId } from "./remote-row-ids";
import { mergeRemoteSidebar, type RemoteSidebarInput } from "./sidebar-merge";

function project(id: number, name: string, origin: string | null): Project {
  return { id, name, path: `/work/${name}`, origin_identity: origin } as Project;
}

function feature(id: number, uuid: string, projectId: number, status = "active"): Feature {
  return {
    id,
    uuid,
    project_id: projectId,
    title: `Conversation ${uuid}`,
    status,
    is_pinned: true,
    spawned_by_feature_id: 99,
  } as Feature;
}

function machine(nodeId: string, connection: MachineConnection = "online"): RegistryMachine {
  return {
    nodeId,
    name: `${nodeId}-name`,
    isSelf: false,
    bundleOnline: true,
    urls: [],
    fingerprint: null,
    connection,
    problem: null,
    baseUrl: `https://${nodeId}:5004`,
  };
}

function snapshot(projects: Project[], features: Feature[]): MachineSnapshot {
  return { projects, features, fetchedAt: 0, cached: false };
}

const LOCAL = [project(1, "cadencr", "github.com/acme/cadencr")];

function input(overrides: Partial<RemoteSidebarInput> = {}): RemoteSidebarInput {
  return {
    localProjects: LOCAL,
    peerIds: ["box"],
    machines: { box: machine("box") },
    snapshots: {
      box: snapshot(
        [project(7, "cadencr", "github.com/acme/cadencr"), project(8, "infra", null)],
        [
          feature(40, "u-shared", 7),
          feature(41, "u-infra", 8),
          feature(42, "u-done", 7, "archived"),
        ],
      ),
    },
    ...overrides,
  };
}

describe("mergeRemoteSidebar", () => {
  it("puts a conversation of a project this machine also has under the local project", () => {
    const merged = mergeRemoteSidebar(input());
    const rows = merged.byLocalProject.get(1) ?? [];
    expect(rows.map((row) => row.uuid)).toEqual(["u-shared"]);
    expect(rows[0]).toMatchObject({
      nodeId: "box",
      machineName: "box-name",
      featureId: 40,
      projectId: 7,
      projectPath: "/work/cadencr",
      offline: false,
    });
    // Rendered under the local project, with nothing pointing at the machine's other rows.
    expect(rows[0].feature).toMatchObject({
      project_id: 1,
      is_pinned: false,
      spawned_by_feature_id: null,
    });
  });

  it("keys rows by uuid with client handles, never the machine's row ids", () => {
    const merged = mergeRemoteSidebar(input());
    const shared = merged.all.find((row) => row.uuid === "u-shared");
    expect(shared?.rowId).toBe(remoteRowId("u-shared"));
    expect(isRemoteRowId(shared?.feature.id ?? 0)).toBe(true);
    expect(merged.byRowId.get(remoteRowId("u-shared"))).toBe(shared);
  });

  it("gives a project only other machines have its own entry, merged by git remote", () => {
    const merged = mergeRemoteSidebar(
      input({
        peerIds: ["box", "mini"],
        machines: { box: machine("box"), mini: machine("mini") },
        snapshots: {
          box: snapshot([project(8, "infra", "github.com/acme/infra")], [feature(41, "u-a", 8)]),
          mini: snapshot([project(3, "infra", "github.com/acme/infra")], [feature(9, "u-b", 3)]),
        },
      }),
    );
    expect(merged.remoteOnlyProjects).toHaveLength(1);
    const [group] = merged.remoteOnlyProjects;
    expect(group.machineNames).toEqual(["box-name", "mini-name"]);
    expect(group.conversations.map((row) => row.uuid)).toEqual(["u-a", "u-b"]);
    expect(isRemoteRowId(group.projectId)).toBe(true);
    expect(group.conversations[0].feature.project_id).toBe(group.projectId);
  });

  it("keeps a project without a git remote apart per machine", () => {
    const merged = mergeRemoteSidebar(input());
    expect(merged.remoteOnlyProjects.map((group) => group.key)).toEqual(["machine:box:8"]);
  });

  it("drops conversations that are not active", () => {
    expect(mergeRemoteSidebar(input()).all.map((row) => row.uuid)).not.toContain("u-done");
  });

  it("keeps an offline machine's last known rows, marked offline", () => {
    const merged = mergeRemoteSidebar(input({ machines: { box: machine("box", "offline") } }));
    expect(merged.all).toHaveLength(2);
    expect(merged.all.every((row) => row.offline)).toBe(true);
    expect(merged.placeholders).toEqual([]);
  });

  it("shows one placeholder for an unreachable machine with nothing cached", () => {
    const merged = mergeRemoteSidebar(
      input({ machines: { box: machine("box", "offline") }, snapshots: {} }),
    );
    expect(merged.all).toEqual([]);
    expect(merged.placeholders).toEqual([
      { nodeId: "box", name: "box-name", connection: "offline", certificateUrl: null },
    ]);
    // Still connecting: no placeholder yet.
    expect(
      mergeRemoteSidebar(input({ machines: { box: machine("box", "connecting") }, snapshots: {} }))
        .placeholders,
    ).toEqual([]);
  });

  it("says where to accept the certificate of a machine a browser cannot trust yet", () => {
    const merged = mergeRemoteSidebar(
      input({ machines: { box: machine("box", "cert_untrusted") }, snapshots: {} }),
    );
    expect(merged.placeholders).toEqual([
      {
        nodeId: "box",
        name: "box-name",
        connection: "cert_untrusted",
        certificateUrl: "https://box:5004",
      },
    ]);
  });

  it("reuses unchanged rows and lists so only changed rows re-render", () => {
    const first = mergeRemoteSidebar(input());
    const refetched = input({
      snapshots: {
        box: snapshot(
          [project(7, "cadencr", "github.com/acme/cadencr"), project(8, "infra", null)],
          [feature(40, "u-shared", 7), { ...feature(41, "u-infra", 8), title: "Renamed" }],
        ),
      },
    });
    const second = mergeRemoteSidebar(refetched, first);
    const firstShared = first.byRowId.get(remoteRowId("u-shared"));
    expect(second.byRowId.get(remoteRowId("u-shared"))).toBe(firstShared);
    expect(second.byLocalProject.get(1)).toBe(first.byLocalProject.get(1));
    const renamed = second.byRowId.get(remoteRowId("u-infra"));
    expect(renamed).not.toBe(first.byRowId.get(remoteRowId("u-infra")));
    expect(renamed?.feature.title).toBe("Renamed");
    // The renamed row's remote-only project is new; nothing else is.
    expect(second.remoteOnlyProjects).not.toBe(first.remoteOnlyProjects);
  });

  it("returns the same lists and groups when a refetch changed nothing", () => {
    const first = mergeRemoteSidebar(input());
    const again = mergeRemoteSidebar(input(), first);
    expect(again.all).toBe(first.all);
    expect(again.byRowId).toBe(first.byRowId);
    expect(again.remoteOnlyProjects).toBe(first.remoteOnlyProjects);
  });
});
