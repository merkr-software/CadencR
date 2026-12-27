import { z } from "zod";
import {
  boundedPins,
  isPeerFingerprint,
  parsePeerPin,
  replacePeerPins,
  type PeerPin,
} from "./mesh-peer-pins";
import { getRuntimeConfig, type RuntimeConfig } from "./runtime-config";

/** The fields of `GET /api/mesh/nodes` that decide what main trusts. */
const meshNodesSchema = z.array(
  z.object({
    id: z.string().min(1),
    is_self: z.boolean(),
    urls: z.array(z.string()),
    fingerprint: z.string().nullable(),
    urls_from_self: z.boolean(),
  }),
);

type MeshNodes = z.infer<typeof meshNodesSchema>;

/**
 * Every paired machine's https origins with its id and fingerprint, and
 * whether it stated them itself (only then may a DNS name pass on the web
 * PKI). A machine without a fingerprint (its remote access off) and its
 * plain-http URLs get no pin: the app window cannot open a TLS connection to
 * them. Neither does one whose fingerprint is malformed: that machine alone
 * shows its certificate as untrusted, the others stay reachable.
 */
export function pinsFromNodes(nodes: MeshNodes): readonly PeerPin[] {
  const pins: PeerPin[] = [];
  for (const node of nodes) {
    if (node.is_self || node.fingerprint === null || !isPeerFingerprint(node.fingerprint)) continue;
    for (const url of node.urls) {
      if (!URL.canParse(url) || new URL(url).protocol !== "https:") continue;
      const source = { nodeId: node.id, publicPki: node.urls_from_self };
      pins.push(parsePeerPin(new URL(url).origin, node.fingerprint, source));
    }
  }
  return boundedPins(pins);
}

/** The paired machines as the local service lists them, read with the launch credential. */
export async function fetchPeerPins(
  config: RuntimeConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<readonly PeerPin[]> {
  if (!config.authToken) throw new Error("The local service credential is unavailable.");
  const response = await fetchImpl(`${config.baseUrl}/api/mesh/nodes`, {
    headers: { "x-cadencr-token": config.authToken },
    signal: AbortSignal.timeout(5000),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`The machine list returned HTTP ${response.status}.`);
  return pinsFromNodes(meshNodesSchema.parse(await response.json()));
}

let queue: Promise<void> = Promise.resolve();

/**
 * Read the paired machines from the local service and trust exactly their
 * certificates. The renderer only asks for a refresh (its device bundle
 * changed): what is trusted comes from the service, never from the page.
 * Refreshes run one after the other, each reading the list anew, so the last
 * one to finish reflects the latest pairing.
 */
export function refreshPeerPins(): Promise<void> {
  const run = queue.then(async () => replacePeerPins(await fetchPeerPins(getRuntimeConfig())));
  // The next refresh waits for this one, whatever its outcome; this caller sees the failure.
  queue = run.catch(() => undefined);
  return run;
}
