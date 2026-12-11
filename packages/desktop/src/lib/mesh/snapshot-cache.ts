import { z } from "zod";
import type { Feature, Project } from "@/api/generated";
import { translateUi } from "@/lib/i18n/ui";
import { readLocalJson, writeLocalJson } from "@/lib/local-json";
import { machineFeaturesSchema, machineProjectsSchema } from "@/lib/mesh/machine-api";
import type { MachineSnapshot } from "@/stores/machine-registry-store";

const STORAGE_PREFIX = "cadencr.mesh.snapshot.";

const cachedSnapshotSchema = z.object({
  fetchedAt: z.number(),
  projects: machineProjectsSchema,
  features: machineFeaturesSchema,
});

/**
 * What a machine last showed, kept on this device so its conversations stay
 * in the sidebar (dimmed, "offline") while it does not answer, across reloads.
 */
export function readCachedSnapshot(nodeId: string): MachineSnapshot | null {
  const cached = readLocalJson(STORAGE_PREFIX + nodeId, cachedSnapshotSchema, () =>
    translateUi(
      "mesh.cache.reset",
      "A machine's saved conversations were unreadable and were reset",
    ),
  );
  if (!cached) return null;
  return {
    fetchedAt: cached.fetchedAt,
    // Written by `writeCachedSnapshot` from service answers, checked above.
    projects: cached.projects as unknown as Project[],
    features: cached.features as unknown as Feature[],
    cached: true,
  };
}

export function writeCachedSnapshot(nodeId: string, snapshot: MachineSnapshot): void {
  writeLocalJson(
    STORAGE_PREFIX + nodeId,
    { fetchedAt: snapshot.fetchedAt, projects: snapshot.projects, features: snapshot.features },
    () => translateUi("mesh.cache.writeFailed", "Couldn't save a machine's conversations"),
  );
}

/** Forget a machine that left the mesh. */
export function dropCachedSnapshot(nodeId: string): void {
  writeLocalJson(STORAGE_PREFIX + nodeId, null, () =>
    translateUi("mesh.cache.writeFailed", "Couldn't save a machine's conversations"),
  );
}

/** Machines this device keeps a snapshot of. */
export function cachedSnapshotNodeIds(): string[] {
  const ids: string[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key?.startsWith(STORAGE_PREFIX)) ids.push(key.slice(STORAGE_PREFIX.length));
  }
  return ids;
}
