/**
 * Handles for other machines' conversations and projects inside this client.
 *
 * The sidebar, its lenses and their stores speak in feature and project ids,
 * and those are row ids of one machine's database: machine B's conversation 5
 * is not this machine's conversation 5. A conversation from another machine is
 * known by its uuid (`Feature.uuid`, unique across the mesh) and gets a handle
 * here, a negative number that no database row ever has, so no store keyed by
 * a local id can mistake it for a local conversation. Handles live as long as
 * the page and are never sent to a service: requests to a machine use that
 * machine's own ids (`RemoteConversation.featureId`).
 */
const rowIdByUuid = new Map<string, number>();
const projectIdByKey = new Map<string, number>();
let nextRowId = -1;
let nextProjectId = -1;

/** The handle of another machine's conversation, by its uuid: the same one every time. */
export function remoteRowId(uuid: string): number {
  let id = rowIdByUuid.get(uuid);
  if (id === undefined) {
    id = nextRowId;
    nextRowId -= 1;
    rowIdByUuid.set(uuid, id);
  }
  return id;
}

/** The handle of a project only other machines have, by its merge key. */
export function remoteProjectId(key: string): number {
  let id = projectIdByKey.get(key);
  if (id === undefined) {
    id = nextProjectId;
    nextProjectId -= 1;
    projectIdByKey.set(key, id);
  }
  return id;
}

/** Whether a feature or project id is a handle for another machine's row, not a local one. */
export function isRemoteRowId(id: number): boolean {
  return id < 0;
}
