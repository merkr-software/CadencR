import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationUiActions } from "@/components/generative-ui/ConversationUiActionsContext";
import { openWorkspaceFile } from "@/components/generative-ui/widget-actions";
import { translateUi } from "@/lib/i18n/ui";

const toasts = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: { error: toasts.error } }));

afterEach(() => {
  vi.clearAllMocks();
});

function makeActions(): ConversationUiActions {
  return {
    scope: "ws-1",
    workspaceRoot: "/repo",
    submitForm: vi.fn(() => Promise.resolve()),
    openFile: vi.fn(),
    runInTerminal: vi.fn(),
  };
}

describe("openWorkspaceFile", () => {
  it("opens a workspace file by its relative path", () => {
    const actions = makeActions();
    openWorkspaceFile(actions, { path: "/repo/src/a.ts", line: 4 }, translateUi);
    expect(actions.openFile).toHaveBeenCalledWith("src/a.ts", 4, undefined);
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("refuses malformed params and files outside the workspace, saying why", () => {
    const actions = makeActions();
    openWorkspaceFile(actions, { path: 42 }, translateUi);
    openWorkspaceFile(actions, { path: "../secret" }, translateUi);
    expect(actions.openFile).not.toHaveBeenCalled();
    expect(toasts.error).toHaveBeenCalledTimes(2);
    expect(toasts.error).toHaveBeenLastCalledWith(expect.stringContaining("../secret"));
  });

  it("acts only inside a conversation", () => {
    openWorkspaceFile(null, { path: "src/a.ts" }, translateUi);
    expect(toasts.error).toHaveBeenCalledWith("This works only inside a conversation.");
  });
});
