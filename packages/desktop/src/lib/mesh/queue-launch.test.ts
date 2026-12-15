// @vitest-environment happy-dom
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ enqueueLaunch: vi.fn() }));
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  enqueueLaunch: api.enqueueLaunch,
}));

const { enqueueRequest, queuedBranch, queueOnMachine } = await import("./queue-launch");

describe("queuedBranch", () => {
  it("maps each worktree choice to what the other machine applies", () => {
    expect(queuedBranch({ backendMode: "skip", checkout: null })).toEqual({ mode: "none" });
    expect(queuedBranch({ backendMode: "skip", checkout: "feat/x" })).toEqual({
      mode: "on_branch",
      branch: "feat/x",
    });
    expect(queuedBranch({ backendMode: "project_branch", base: "main" })).toEqual({
      mode: "project_branch",
      base: "main",
    });
    expect(queuedBranch({ backendMode: "reuse", reuseBranch: "feat/y" })).toEqual({
      mode: "pushed_branch",
      branch: "feat/y",
    });
    expect(queuedBranch({ backendMode: "new", baseBranch: null })).toEqual({
      mode: "new_worktree",
      base: null,
    });
  });
});

describe("enqueueRequest", () => {
  it("carries the prompt, its attachments and the composer's settings", () => {
    const attachment = {
      base64: "aGk=",
      mimeType: "image/png",
      fileName: "a.png",
      kind: "image" as const,
    };
    expect(
      enqueueRequest(
        "node-b",
        4,
        {
          text: "Fix it",
          attachments: [attachment],
          choice: { backendMode: "new", baseBranch: "main" },
          selection: { providerId: "claude_code", modelId: "haiku" },
          settings: { permissionMode: "plan", accessMode: "default", thinkingEffort: "high" },
        },
        "6f1c2b9e-1a2b-4c3d-8e9f-0a1b2c3d4e5f",
      ),
    ).toEqual({
      uuid: "6f1c2b9e-1a2b-4c3d-8e9f-0a1b2c3d4e5f",
      target_node_id: "node-b",
      project_id: 4,
      prompt: "Fix it",
      attachments: [attachment],
      branch: { mode: "new_worktree", base: "main" },
      provider: "claude_code",
      model: "haiku",
      thinking_level: "high",
      permission_mode: "plan",
      access_mode: "default",
    });
  });
});

describe("queueOnMachine", () => {
  const payload = (settings: { claudeProfile?: string; fastMode?: boolean }) => ({
    text: "Fix it",
    choice: { backendMode: "new" as const, baseBranch: null },
    selection: { providerId: "claude_code", modelId: "haiku" },
    settings: {
      permissionMode: "default" as const,
      accessMode: "default" as const,
      thinkingEffort: undefined,
      ...settings,
    },
  });
  const context = {
    featureId: 5,
    projectId: 4,
    queryClient: new QueryClient(),
    machineName: "devbox",
  };

  it.each([
    ["a profile", { claudeProfile: "work" }],
    ["Fast mode", { fastMode: true }],
  ])(
    "refuses before queuing a launch that would drop %s, so the draft stays",
    async (_, settings) => {
      await expect(queueOnMachine("node-b", payload(settings), context)).rejects.toThrow(
        "default profile and without Fast mode",
      );
      expect(api.enqueueLaunch).not.toHaveBeenCalled();
    },
  );
});
