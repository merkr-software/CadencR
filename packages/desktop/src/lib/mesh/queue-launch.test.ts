import { describe, expect, it } from "vitest";
import { enqueueRequest, queuedBranch } from "./queue-launch";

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
