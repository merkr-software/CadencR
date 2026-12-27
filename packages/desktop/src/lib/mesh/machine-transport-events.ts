/**
 * What happened to this client's line to a machine, for the sockets the
 * registry does not own (each open conversation of that machine):
 * - `unpaired`: the machine left the mesh; its conversations close and
 *   anything still waiting to be sent there fails;
 * - `rebound`: its address or this device's token there changed; its
 *   conversations reconnect through the new client.
 */
export type MachineTransportChange = "unpaired" | "rebound";

type Listener = (nodeId: string, change: MachineTransportChange) => void;

const listeners = new Set<Listener>();

export function onMachineTransportChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function emitMachineTransportChange(nodeId: string, change: MachineTransportChange): void {
  for (const listener of listeners) listener(nodeId, change);
}
