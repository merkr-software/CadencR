import { ipcMain, type BrowserWindow } from "electron";
import { z } from "zod";
import {
  MESH_PEER_FETCH_ABORT_CHANNEL,
  MESH_PEER_FETCH_CHANNEL,
  MESH_PEER_REFRESH_CHANNEL,
  MESH_PEER_SOCKET_CHANNEL,
  type MeshPeerFetchRequest,
  type MeshPeerFetchResponse,
  type MeshPeerSocketRequest,
} from "../../src/shared/mesh-peer-wire";
import { assertTrustedSender } from "./ipc";
import { sendPeerRequest } from "./mesh-peer-http";
import { onPeerTrustRetired } from "./mesh-peer-pins";
import { refusePeerSocket, relayPeerSocket } from "./mesh-peer-socket";
import { PeerConnections } from "./mesh-peer-tls";
import { refreshPeerPins } from "./mesh-peer-trust";
import { getRuntimeConfig } from "./runtime-config";

const meshPeerRequestIdSchema = z.string().min(1).max(64);

const meshPeerNodeIdSchema = z.string().min(1).max(128);

const meshPeerFetchRequestSchema = z.object({
  nodeId: meshPeerNodeIdSchema,
  url: z.string(),
  method: z.string().min(1).max(16),
  headers: z.array(z.tuple([z.string(), z.string()])).max(128),
  body: z.instanceof(Uint8Array).nullable(),
}) satisfies z.ZodType<MeshPeerFetchRequest>;

const meshPeerSocketRequestSchema = z.object({
  nodeId: meshPeerNodeIdSchema,
  url: z.string(),
  protocols: z.array(z.string()).max(8),
}) satisfies z.ZodType<MeshPeerSocketRequest>;

/**
 * The renderer's calls to the other machines of the mesh. It names a machine
 * and a URL; main decides whether that origin is that machine's, opens the
 * connection and checks the certificate pinned for that machine at that
 * exact origin. The
 * paired machines come from the local service (`mesh:refresh-peer-pins`): the
 * renderer names no origin to trust and no certificate.
 */
export function registerMeshPeerPinsIpc(getMainWindow: () => BrowserWindow | null): void {
  const connections = new PeerConnections();
  onPeerTrustRetired((peers) => connections.retire(peers));
  const inFlight = new Map<string, AbortController>();

  ipcMain.handle(MESH_PEER_REFRESH_CHANNEL, async (event) => {
    assertTrustedSender(event, getMainWindow);
    await refreshPeerPins();
  });
  ipcMain.handle(
    MESH_PEER_FETCH_CHANNEL,
    async (event, rawId: unknown, rawRequest: unknown): Promise<MeshPeerFetchResponse> => {
      assertTrustedSender(event, getMainWindow);
      const key = `${event.sender.id}:${meshPeerRequestIdSchema.parse(rawId)}`;
      const request = meshPeerFetchRequestSchema.parse(rawRequest);
      const controller = new AbortController();
      inFlight.set(key, controller);
      try {
        return await sendPeerRequest(request, {
          connections,
          launchToken: getRuntimeConfig().authToken,
          signal: controller.signal,
        });
      } finally {
        // A reloaded page may reuse the id meanwhile: its request stays abortable.
        if (inFlight.get(key) === controller) inFlight.delete(key);
      }
    },
  );
  // Listeners of `send`/`postMessage` report a refusal in the log, never by
  // throwing: an exception there would reach main's uncaught handler.
  ipcMain.on(MESH_PEER_FETCH_ABORT_CHANNEL, (event, rawId: unknown) => {
    const id = meshPeerRequestIdSchema.safeParse(rawId);
    try {
      assertTrustedSender(event, getMainWindow);
    } catch (error) {
      console.error("[mesh] refused a machine request abort", { error });
      return;
    }
    if (!id.success) {
      console.error("[mesh] a machine request abort named no request", { error: id.error });
      return;
    }
    inFlight.get(`${event.sender.id}:${id.data}`)?.abort();
  });
  ipcMain.on(MESH_PEER_SOCKET_CHANNEL, (event, rawRequest: unknown) => {
    const [port] = event.ports;
    if (port === undefined) {
      console.error("[mesh] a machine socket request came without its message port");
      return;
    }
    try {
      assertTrustedSender(event, getMainWindow);
      relayPeerSocket(port, meshPeerSocketRequestSchema.parse(rawRequest), {
        connections,
        launchToken: getRuntimeConfig().authToken,
      });
    } catch (error) {
      console.error("[mesh] refused a machine socket", { error });
      refusePeerSocket(port, String(error));
    }
  });
}
