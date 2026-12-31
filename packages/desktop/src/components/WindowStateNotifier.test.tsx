// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { toast } from "@/lib/toast";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearDesktopBridgeOverrideForTests,
  setDesktopBridgeOverrideForTests,
} from "@/lib/desktop-bridge";
import type { WindowStateNotice } from "@/shared/window-state-notice";
import { WindowStateNotifier } from "./WindowStateNotifier";

afterEach(() => {
  cleanup();
  clearDesktopBridgeOverrideForTests();
  vi.restoreAllMocks();
});

/** Main's side: notices waiting until drained, and the ping it sends when more arrive. */
function fakeMain(initial: WindowStateNotice[]): {
  add: (notice: WindowStateNotice) => void;
} {
  let pending = initial;
  let ping = (): void => undefined;
  setDesktopBridgeOverrideForTests({
    windowStateNotices: () => {
      const drained = pending;
      pending = [];
      return Promise.resolve(drained);
    },
    onWindowStateNotice: (cb) => {
      ping = cb;
      return () => undefined;
    },
  });
  return {
    add: (notice) => {
      pending = [...pending, notice];
      ping();
    },
  };
}

describe("WindowStateNotifier", () => {
  it("shows a read failure from before it mounted, then a later save failure, once each", async () => {
    const warning = vi.spyOn(toast, "warning");
    const main = fakeMain([{ failure: "read", message: "window-state.json is not JSON" }]);

    render(<WindowStateNotifier />);
    await waitFor(() => expect(warning).toHaveBeenCalledTimes(1));
    expect(warning).toHaveBeenLastCalledWith("Couldn't restore the window's size and position", {
      description: "The window opened at its default size: window-state.json is not JSON",
    });

    main.add({ failure: "save", message: "EACCES: permission denied" });
    await waitFor(() => expect(warning).toHaveBeenCalledTimes(2));
    expect(warning).toHaveBeenLastCalledWith("Couldn't save the window's size and position", {
      description: "The next launch opens at the last place saved: EACCES: permission denied",
    });
  });

  it("shows a notice drained by an effect that was cleaned up meanwhile (StrictMode)", async () => {
    const warning = vi.spyOn(toast, "warning");
    fakeMain([{ failure: "read", message: "window-state.json is not JSON" }]);

    render(
      <StrictMode>
        <WindowStateNotifier />
      </StrictMode>,
    );
    await waitFor(() => expect(warning).toHaveBeenCalledTimes(1));
  });

  it("says so when the notices cannot be read", async () => {
    const error = vi.spyOn(toast, "error");
    setDesktopBridgeOverrideForTests({
      windowStateNotices: () => Promise.resolve([{ failure: "unknown" }]),
      onWindowStateNotice: () => () => undefined,
    });

    render(<WindowStateNotifier />);
    await waitFor(() => expect(error).toHaveBeenCalledTimes(1));
    expect(error.mock.calls[0]?.[0]).toBe("Couldn't check the window's size and position");
  });
});
