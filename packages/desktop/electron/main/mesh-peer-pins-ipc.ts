import { ipcMain, type BrowserWindow } from "electron";
import { assertTrustedSender } from "./ipc";
import { setPeerPins } from "./mesh-peer-pins";

/** The renderer hands over the mesh machines' certificates each time its device bundle changes. */
export function registerMeshPeerPinsIpc(getMainWindow: () => BrowserWindow | null): void {
  ipcMain.handle("mesh:set-peer-pins", (event, pins: unknown) => {
    assertTrustedSender(event, getMainWindow);
    setPeerPins(pins);
  });
}
