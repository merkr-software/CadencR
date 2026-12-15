import { ipcRenderer } from "electron";
import {
  MESH_PEER_FETCH_ABORT_CHANNEL,
  MESH_PEER_FETCH_CHANNEL,
  MESH_PEER_REFRESH_CHANNEL,
  MESH_PEER_SOCKET_CHANNEL,
  type MeshPeerFetchRequest,
  type MeshPeerFetchResponse,
  type MeshPeerSocketCommand,
  type MeshPeerSocketEvent,
  type MeshPeerSocketHandle,
  type MeshPeerSocketRequest,
} from "../../src/shared/mesh-peer-wire";

/**
 * The renderer's calls to the other machines of the mesh, made by main
 * (`electron/main/mesh-peer-pins-ipc.ts`), which owns every trust decision.
 */
export const meshPeerBridge = {
  /** The paired machines changed: main reads them from the local service again. */
  refreshMeshPeerPins: (): Promise<void> => ipcRenderer.invoke(MESH_PEER_REFRESH_CHANNEL),
  meshPeerFetch: (id: string, request: MeshPeerFetchRequest): Promise<MeshPeerFetchResponse> =>
    ipcRenderer.invoke(MESH_PEER_FETCH_CHANNEL, id, request),
  abortMeshPeerFetch: (id: string): void => {
    ipcRenderer.send(MESH_PEER_FETCH_ABORT_CHANNEL, id);
  },
  openMeshPeerSocket: (
    request: MeshPeerSocketRequest,
    onEvent: (event: MeshPeerSocketEvent) => void,
  ): MeshPeerSocketHandle => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (message: MessageEvent<MeshPeerSocketEvent>) => {
      onEvent(message.data);
      if (message.data.type === "close") port1.close();
    };
    port1.start();
    ipcRenderer.postMessage(MESH_PEER_SOCKET_CHANNEL, request, [port2]);
    const post = (command: MeshPeerSocketCommand): void => port1.postMessage(command);
    return {
      send: (data) => post({ type: "send", data }),
      close: (code, reason) => post({ type: "close", code, reason }),
    };
  },
};
