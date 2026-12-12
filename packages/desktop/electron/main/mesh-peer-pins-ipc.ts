import { ipcMain, type BrowserWindow } from "electron";
import { assertTrustedSender } from "./ipc";
import { refreshPeerPins } from "./mesh-peer-trust";

/**
 * The renderer's device bundle changed: main reads the paired machines from
 * the local service again. The renderer names no origin and no certificate.
 */
export function registerMeshPeerPinsIpc(getMainWindow: () => BrowserWindow | null): void {
  ipcMain.handle("mesh:refresh-peer-pins", async (event) => {
    assertTrustedSender(event, getMainWindow);
    await refreshPeerPins();
  });
}
