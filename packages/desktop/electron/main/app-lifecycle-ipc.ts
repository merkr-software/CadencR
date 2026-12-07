import { ipcMain, type BrowserWindow } from "electron";
import { z } from "zod";
import { FIRST_FRAME_CHANNEL } from "../../src/shared/first-frame";
import {
  WINDOW_STATE_NOTICES_CHANNEL,
  type WindowStateNotice,
} from "../../src/shared/window-state-notice";
import type { ServiceStatus } from "../../src/shared/service-status";
import type { AppCloseAnswer } from "../../src/shared/app-close";
import { assertTrustedSender, senderRejection } from "./ipc";

/** The close confirmation, owned by main (see `close-coordinator`). */
export interface AppCloseIpc {
  confirm: (id: number, answer: AppCloseAnswer) => Promise<void> | void;
  acknowledge: (id: number) => void;
  cancel: (id: number) => void;
  requestQuit: () => void;
}

export interface ServiceIpc {
  status: () => ServiceStatus;
  restart: () => Promise<void>;
}

export interface AppLifecycleIpcOptions {
  getMainWindow: () => BrowserWindow | null;
  appClose: AppCloseIpc;
  service: ServiceIpc;
  /** The renderer painted its first frame on `background` (`startup-reveal.ts`). */
  firstFrame: (sender: { id: number }, background: unknown) => void;
  /** The window-state notices not shown yet (`window-state.ts`). */
  windowStateNotices: () => WindowStateNotice[];
}

/** Showing, quitting, closing and the service's life: every channel the main window answers. */
export function registerAppLifecycleIpc({
  getMainWindow,
  appClose,
  service,
  firstFrame,
  windowStateNotices,
}: AppLifecycleIpcOptions): void {
  const handle = (channel: string, run: (arg: unknown) => unknown): void => {
    ipcMain.handle(channel, (event, arg: unknown) => {
      assertTrustedSender(event, getMainWindow);
      return run(arg);
    });
  };
  const requestId = z.number().int().positive();
  const confirmation = z.object({ id: requestId, resumeAgents: z.boolean() }).strict();
  handle("app:confirm-close", (raw) => {
    const { id, resumeAgents } = confirmation.parse(raw);
    return appClose.confirm(id, { resumeAgents });
  });
  handle("app:acknowledge-close", (id) => appClose.acknowledge(requestId.parse(id)));
  handle("app:cancel-close", (id) => appClose.cancel(requestId.parse(id)));
  handle("app:request-quit", () => appClose.requestQuit());
  handle("service:status", () => service.status());
  handle("service:restart", () => service.restart());
  handle(WINDOW_STATE_NOTICES_CHANNEL, () => windowStateNotices());
  // A message, not a request: the renderer never waits for its window to show.
  ipcMain.on(FIRST_FRAME_CHANNEL, (event, background: unknown) => {
    const rejection = senderRejection(event, getMainWindow);
    if (rejection === null) firstFrame(event.sender, background);
    else console.warn(`Ignored ${FIRST_FRAME_CHANNEL}: ${rejection}`);
  });
}
