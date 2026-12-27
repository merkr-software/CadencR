import { describe, expect, it } from "vitest";
import type { AgentBlockData } from "@/types/agent-block";
import { buildMessagePatch } from "./ws-block-mutations";
import {
  parseTodosFromBlocks,
  refreshedTodosPatch,
  savedTodosOf,
  todosPatch,
} from "./ws-task-todos";

function toolCall(
  id: string,
  toolName: string,
  args: Record<string, unknown>,
  toolUseId?: string,
): AgentBlockData {
  return {
    id,
    type: "tool_call",
    content: JSON.stringify(args),
    toolArgs: JSON.stringify(args),
    toolName,
    ...(toolUseId ? { toolUseId } : {}),
  };
}

function toolResult(toolUseId: string, content: Record<string, unknown>): AgentBlockData {
  return {
    id: `result-${toolUseId}`,
    type: "tool_result",
    content: JSON.stringify(content),
    isError: false,
    sourceToolName: "TaskCreate",
    toolUseId,
  };
}

function todoWrite(todos: Array<Record<string, unknown>>): AgentBlockData {
  return toolCall("todo-write-1", "TodoWrite", { todos }, "todo-write-tool-1");
}

describe("TaskCreate and TaskUpdate todo extraction", () => {
  it("reconstructs todos from TaskCreate result IDs and TaskUpdate patches", () => {
    const blocks: AgentBlockData[] = [
      toolCall(
        "create-1",
        "TaskCreate",
        { subject: "Write replay tests", activeForm: "Writing replay tests" },
        "create-tool-1",
      ),
      toolResult("create-tool-1", { id: "task-1" }),
      toolCall(
        "update-1",
        "TaskUpdate",
        { taskId: "task-1", status: "in_progress", activeForm: "Implementing replay" },
        "update-tool-1",
      ),
      toolCall(
        "create-2",
        "TaskCreate",
        { subject: "Add task todos", activeForm: "Adding task todos" },
        "create-tool-2",
      ),
      toolResult("create-tool-2", { taskId: "task-2" }),
      toolCall(
        "update-2",
        "TaskUpdate",
        { taskId: "task-2", subject: "Add TaskCreate todos", status: "completed" },
        "update-tool-2",
      ),
    ];

    expect(parseTodosFromBlocks(blocks)).toEqual([
      {
        content: "Write replay tests",
        status: "in_progress",
        activeForm: "Implementing replay",
      },
      {
        content: "Add TaskCreate todos",
        status: "completed",
        activeForm: "Adding task todos",
      },
    ]);
  });

  it("removes deleted TaskUpdate todos", () => {
    const blocks: AgentBlockData[] = [
      toolCall("create-1", "TaskCreate", { subject: "Remove me" }, "create-tool-1"),
      toolResult("create-tool-1", { id: "task-1" }),
      toolCall("update-1", "TaskUpdate", { taskId: "task-1", status: "deleted" }),
    ];

    expect(parseTodosFromBlocks(blocks)).toEqual([]);
  });

  it("does not let a TaskCreate result override a later TodoWrite snapshot", () => {
    const blocks: AgentBlockData[] = [
      toolCall("create-1", "TaskCreate", { subject: "Older task" }, "create-tool-1"),
      todoWrite([
        {
          content: "Latest TodoWrite task",
          status: "completed",
          activeForm: "Finishing latest task",
        },
      ]),
      toolResult("create-tool-1", { id: "task-1" }),
    ];

    expect(parseTodosFromBlocks(blocks)).toEqual([
      {
        content: "Latest TodoWrite task",
        status: "completed",
        activeForm: "Finishing latest task",
      },
    ]);
  });

  it("uses nested TaskCreate result IDs so TaskUpdate can patch created todos", () => {
    const blocks: AgentBlockData[] = [
      toolCall(
        "create-1",
        "TaskCreate",
        { subject: "Initial task", activeForm: "Doing initial task" },
        "create-tool-1",
      ),
      toolResult("create-tool-1", { task: { id: "task-1", subject: "Initial task" } }),
      toolCall(
        "update-1",
        "TaskUpdate",
        {
          taskId: "task-1",
          subject: "Renamed task",
          status: "completed",
          activeForm: "Finishing renamed task",
        },
        "update-tool-1",
      ),
    ];

    expect(parseTodosFromBlocks(blocks)).toEqual([
      {
        content: "Renamed task",
        status: "completed",
        activeForm: "Finishing renamed task",
      },
    ]);
  });

  it("uses Claude text TaskCreate result IDs so TaskUpdate can patch created todos", () => {
    const blocks: AgentBlockData[] = [
      toolCall(
        "create-1",
        "TaskCreate",
        { subject: "Initial task", activeForm: "Doing initial task" },
        "create-tool-1",
      ),
      {
        id: "result-create-tool-1",
        type: "tool_result",
        content: "Task #1 created successfully: Initial task",
        isError: false,
        sourceToolName: "TaskCreate",
        toolUseId: "create-tool-1",
      },
      toolCall(
        "update-1",
        "TaskUpdate",
        {
          taskId: "1",
          subject: "Renamed task",
          status: "completed",
          activeForm: "Finishing renamed task",
        },
        "update-tool-1",
      ),
    ];

    expect(parseTodosFromBlocks(blocks)).toEqual([
      {
        content: "Renamed task",
        status: "completed",
        activeForm: "Finishing renamed task",
      },
    ]);
  });

  it("deletes todos when TaskUpdate references Claude text result task IDs", () => {
    const blocks: AgentBlockData[] = [
      toolCall("create-1", "TaskCreate", { subject: "Remove me" }, "create-tool-1"),
      {
        id: "result-create-tool-1",
        type: "tool_result",
        content: "Task #1 created successfully: Remove me",
        isError: false,
        sourceToolName: "TaskCreate",
        toolUseId: "create-tool-1",
      },
      toolCall("update-1", "TaskUpdate", { taskId: "1", status: "deleted" }),
    ];

    expect(parseTodosFromBlocks(blocks)).toEqual([]);
  });

  it("updates todos when a TaskUpdate block receives input_json_delta mutations", () => {
    const create = toolCall(
      "create-1",
      "TaskCreate",
      { subject: "Initial task", activeForm: "Doing initial task" },
      "create-tool-1",
    );
    const result = toolResult("create-tool-1", { task: { id: "task-1", subject: "Initial task" } });
    const update = toolCall(
      "update-1",
      "TaskUpdate",
      { taskId: "task-1", status: "completed", subject: "Renamed task" },
      "update-tool-1",
    );

    const patch = buildMessagePatch(
      [create, result, update],
      [{ action: "update", block: { id: update.id, type: "tool_call", content: update.content } }],
      {
        enterPlanModeRequested: false,
      },
    );

    expect(patch.todos).toEqual([
      {
        content: "Renamed task",
        status: "completed",
        activeForm: "Doing initial task",
      },
    ]);
  });
});

describe("the list of a conversation whose first messages are not loaded", () => {
  const savedTask = (id: number, status: string) => ({
    taskId: String(id),
    content: `Task ${id}`,
    status,
    activeForm: "",
  });
  const createCall = (messageId: number, task: number) =>
    toolCall(`msg-${messageId}`, "TaskCreate", { subject: `Task ${task}` }, `create-${task}`);
  const createResult = (messageId: number, task: number): AgentBlockData => ({
    ...toolResult(`create-${task}`, {}),
    id: `msg-${messageId}`,
    content: `Task #${task} created successfully: Task ${task}`,
  });
  const updateCall = (id: string, task: number, status: string) =>
    toolCall(id, "TaskUpdate", { taskId: String(task), status });
  const progress = (todos: { status: string }[] | undefined) =>
    todos && `${todos.filter((todo) => todo.status === "completed").length}/${todos.length}`;

  // Seen in a real conversation: 15/18 in the sidebar, 9/12 in the composer.
  // Tasks 1 to 6 were created before the loaded window.
  const saved = savedTodosOf({
    todos: Array.from({ length: 18 }, (_, index) =>
      savedTask(index + 1, index < 15 ? "completed" : "pending"),
    ),
    oldestMessageId: 100,
  });
  const loaded = Array.from({ length: 12 }, (_, index) => index + 7).flatMap((task) => [
    createCall(task * 100, task),
    createResult(task * 100 + 1, task),
    ...(task <= 15 ? [updateCall(`msg-${task * 100 + 2}`, task, "completed")] : []),
  ]);

  it("counts the tasks created before the loaded messages", () => {
    expect(progress(parseTodosFromBlocks(loaded))).toBe("9/12");
    expect(progress(parseTodosFromBlocks(loaded, saved))).toBe("15/18");
  });

  it("applies live updates to tasks created before the loaded messages", () => {
    const live = [
      ...loaded,
      updateCall("ws-1", 2, "in_progress"),
      updateCall("ws-2", 16, "completed"),
    ];

    expect(progress(parseTodosFromBlocks(live, saved))).toBe("15/18");
    expect(parseTodosFromBlocks(live, saved)?.[1].status).toBe("in_progress");
  });

  it("ignores calls loaded later from before the saved window", () => {
    const older = [createCall(50, 1), createResult(51, 1), createCall(52, 99)];

    expect(progress(parseTodosFromBlocks([...older, ...loaded], saved))).toBe("15/18");
  });

  it("counts a call the service had saved but not completed yet", () => {
    // The row of a tool call is written empty when it starts: the list read
    // then misses it although its message is part of the snapshot.
    const blocks = [...loaded, updateCall("msg-1900", 16, "completed")];

    expect(progress(parseTodosFromBlocks(blocks, saved))).toBe("16/18");
  });

  it("shows the saved list when no loaded message holds a todo call", () => {
    const text: AgentBlockData = { id: "msg-2000", type: "text", content: "done" };

    expect(progress(todosPatch([], [text], saved).todos)).toBe("15/18");
  });

  it("keeps the list shown when nothing in it changed", () => {
    const shown = parseTodosFromBlocks(loaded, saved) ?? [];

    expect(todosPatch(shown, loaded, saved)).toEqual({});
  });

  it("starts a task list over from a saved TodoWrite snapshot", () => {
    const snapshot = savedTodosOf({
      todos: [{ content: "Old", status: "completed", activeForm: "" }],
      oldestMessageId: 100,
    });

    expect(progress(parseTodosFromBlocks([createCall(200, 1)], snapshot))).toBe("0/1");
  });

  it("replays a sub-agent's calls where they were saved, not under its parent", () => {
    // The service saved: agent started, task 16 in progress (main agent), then
    // task 16 completed (sub-agent).
    const agent: AgentBlockData = {
      ...toolCall("msg-1900", "Agent", {}, "agent-1"),
      childBlocks: [updateCall("msg-1903", 16, "completed")],
    };
    const blocks = [...loaded, agent, updateCall("msg-1902", 16, "in_progress")];

    expect(progress(parseTodosFromBlocks(blocks, saved))).toBe("16/18");
  });

  it("keeps the last of the lists that parallel sub-agents wrote", () => {
    const writer = (id: number, child: number, content: string): AgentBlockData => ({
      ...toolCall(`msg-${id}`, "Agent", {}, `agent-${id}`),
      childBlocks: [toolCall(`msg-${child}`, "TodoWrite", { todos: [{ content }] })],
    });

    const todos = parseTodosFromBlocks([writer(10, 40, "saved last"), writer(11, 30, "earlier")]);

    expect(todos?.map((todo) => todo.content)).toEqual(["saved last"]);
  });

  it("falls back to the last readable snapshot, not to the saved list", () => {
    const opened = savedTodosOf({ todos: [{ content: "At opening" }], oldestMessageId: 100 });
    const live = toolCall("msg-200", "TodoWrite", { todos: [{ content: "Live" }] });
    const interrupted: AgentBlockData = {
      ...toolCall("msg-201", "TodoWrite", {}),
      content: '{"todos":[{"con',
      toolArgs: "",
    };

    const { todos } = todosPatch([], [live, interrupted], opened);

    expect(todos?.map((todo) => todo.content)).toEqual(["Live"]);
  });

  it("gives a reused task number to the new task, in its place", () => {
    const blocks = [
      createCall(200, 1),
      createResult(201, 1),
      createCall(202, 2),
      createResult(203, 2),
      toolCall("msg-204", "TaskCreate", { subject: "After the clear" }, "create-again"),
      { ...createResult(205, 1), toolUseId: "create-again" },
    ];

    expect(parseTodosFromBlocks(blocks)?.map((todo) => todo.content)).toEqual([
      "Task 2",
      "After the clear",
    ]);
  });

  it("takes a later read of the saved list, and leaves the one shown without it", () => {
    const session = { todos: [], savedTodos: saved };
    const later = Array.from({ length: 18 }, (_, index) => savedTask(index + 1, "completed"));

    const patch = refreshedTodosPatch(session, [], later);

    expect(progress(patch.todos)).toBe("18/18");
    expect(patch.savedTodos?.fromMessageId).toBe(100);
    expect(refreshedTodosPatch(session, loaded, null)).toEqual({});
  });

  it("keeps the later of two parallel snapshots when the earlier one ends last", () => {
    const [first, second] = ["Ends last", "Saved last"].map((content, index) =>
      toolCall(`msg-${130 + index}`, "TodoWrite", { todos: [{ content }] }),
    );

    const patch = buildMessagePatch([first, second], [{ action: "update", block: first }], {
      enterPlanModeRequested: false,
    });

    expect(patch.todos?.map((todo) => todo.content)).toEqual(["Saved last"]);
  });

  it("shows the last of several snapshots received in one frame", () => {
    const blocks = ["First", "Second"].map((content, index) =>
      toolCall(`msg-${200 + index}`, "TodoWrite", { todos: [{ content }] }),
    );
    const mutations = blocks.map((block) => ({ action: "append" as const, block }));

    const patch = buildMessagePatch(blocks, mutations, { enterPlanModeRequested: false });

    expect(patch.todos?.map((todo) => todo.content)).toEqual(["Second"]);
  });

  it("has no saved list when the agent never wrote one", () => {
    expect(savedTodosOf({ todos: null, oldestMessageId: 100 })).toBeNull();
  });
});
