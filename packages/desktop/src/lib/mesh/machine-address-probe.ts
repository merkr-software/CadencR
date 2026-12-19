import { z } from "zod";
import { createMachineClient } from "./machine-client";
import { usableBaseUrls } from "./machine-registry-bundle";

/** A probe is a reachability question: it gives up well before a request would. */
const PROBE_TIMEOUT_MS = 5_000;

const nodeIdentitySchema = z.array(z.object({ id: z.string(), is_self: z.boolean() }));

/** The machine's other approved addresses (its advertised URLs), in its order, without `current`. */
export function alternateBaseUrls(urls: readonly string[], current: string | null): string[] {
  return [...new Set(usableBaseUrls(urls))].filter((url) => url !== current);
}

/**
 * Whether `baseUrl` answers as `nodeId` with this device's token there: a
 * read of its node list, which names the machine answering. Nothing is
 * retried or changed there.
 */
export async function answersAs(nodeId: string, baseUrl: string, token: string): Promise<boolean> {
  const client = createMachineClient({ nodeId, baseUrl, token, onAuthRejected: () => undefined });
  const nodes = nodeIdentitySchema.parse(
    await client.get<unknown>("/api/mesh/nodes", { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) }),
  );
  return nodes.some((node) => node.is_self && node.id === nodeId);
}

/**
 * The first of `candidates` that answers as the machine, or null when none
 * does. A candidate that fails is that address's answer, not an error to
 * report: the machine keeps showing offline until one answers.
 */
export async function findReachableAddress(
  nodeId: string,
  candidates: readonly string[],
  token: string,
  probe: typeof answersAs = answersAs,
): Promise<string | null> {
  for (const url of candidates) {
    const reached = await probe(nodeId, url, token).then(
      (answered) => answered,
      () => false,
    );
    if (reached) return url;
  }
  return null;
}
