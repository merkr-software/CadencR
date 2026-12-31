import { describe, expect, it, vi } from "vitest";
import { registerGitActionHost, runGitAction } from "./git-action-host";

describe("runGitAction", () => {
  it("runs the action in its own conversation, whichever others are on screen", () => {
    const first = vi.fn(() => true);
    const second = vi.fn(() => true);
    const leave = [registerGitActionHost(1, first), registerGitActionHost(2, second)];

    expect(runGitAction(1, "push")).toBe(true);
    expect(first).toHaveBeenCalledExactlyOnceWith("push");
    expect(second).not.toHaveBeenCalled();
    for (const off of leave) off();
    expect(runGitAction(1, "push")).toBe(false);
  });

  it("keeps the header that took over when the one before it leaves", () => {
    const leaveOld = registerGitActionHost(1, vi.fn());
    const current = vi.fn(() => true);
    const leave = registerGitActionHost(1, current);
    leaveOld();
    expect(runGitAction(1, "update")).toBe(true);
    expect(current).toHaveBeenCalledOnce();
    leave();
  });
});
