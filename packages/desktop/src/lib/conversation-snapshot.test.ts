import { describe, expect, it } from "vitest";
import type { FeatureAgentStateResponse } from "@/api/generated";
import { conversationSnapshot } from "./conversation-snapshot";

describe("conversationSnapshot", () => {
  it("carries the todo list the service replayed from the whole conversation", () => {
    const todo = { taskId: "1", content: "First task", status: "completed", activeForm: "" };
    const response = {
      sessions: [
        { sessionDbId: 5, status: "idle", blocks: [], oldestMessageId: 90, todos: [todo] },
      ],
    } as unknown as FeatureAgentStateResponse;

    expect(conversationSnapshot(response, 7)?.savedTodos).toEqual({
      items: [todo],
      fromMessageId: 90,
    });
  });
});
