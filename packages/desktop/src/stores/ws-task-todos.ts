import type { AgentBlockData } from "@/types/agent-block";
import { isTaskTodoTool, isTodoTool } from "@/lib/tool-adapter";
import { isToolArgsObject as isRecord, parseToolArgsObject, stringArg } from "@/lib/tool-args";
import type { TodoItem } from "@/types/agent";
import { blockMessageDbId } from "./ws-message-identity";

/**
 * The agent's todo list as the service replayed it from the whole saved
 * conversation. The transcript opens on its last messages only, so the calls
 * that created most tasks are usually not among the loaded blocks: the list is
 * this one with the loaded calls replayed on top. Replaying a call it already
 * counts changes nothing (the last write of each field wins), as long as every
 * later call is replayed too, in the order they were saved: hence
 * `fromMessageId`.
 */
export interface SavedTodos {
  items: SavedTodoItem[];
  /** Every message from this database id on is loaded, or arrives live. */
  fromMessageId: number;
}

interface SavedTodoItem extends TodoItem {
  /** The task `TaskUpdate` names; absent from a `TodoWrite` list. */
  taskId?: string;
}

/** The todo list of a saved session; null when its agent never wrote one. */
export function savedTodosOf(session: {
  todos?: unknown[] | null;
  oldestMessageId?: number | null;
}): SavedTodos | null {
  if (!session.todos) return null;
  return {
    items: session.todos.filter(isRecord).map((todo) => {
      const taskId = stringArg(todo, "taskId");
      return taskId === undefined ? todoItem(todo) : { ...todoItem(todo), taskId };
    }),
    fromMessageId: session.oldestMessageId ?? 0,
  };
}

/**
 * The todo list these blocks leave, over the saved one: that of the last
 * readable call, a `TodoWrite` snapshot or the replay of the task tools.
 * Undefined when they hold no readable todo call. `liveIds` names the blocks
 * just changed: they count wherever they are, as a plan can be restated all
 * turn long in a row far above the loaded messages.
 */
export function parseTodosFromBlocks(
  blocks: AgentBlockData[],
  saved: SavedTodos | null = null,
  liveIds: ReadonlySet<string> | null = null,
): TodoItem[] | undefined {
  const calls = savedOrder(
    blocks,
    (block, id) =>
      (id ?? Infinity) >= (saved?.fromMessageId ?? 0) || liveIds?.has(block.id) === true,
  );
  for (const block of calls.toReversed()) {
    if (isTaskTodoCall(block)) return replayTaskTodos(calls, saved?.items ?? []);
    const items = block.type === "tool_call" ? todoWriteItems(block) : undefined;
    if (items) return items;
  }
  return undefined;
}

/** The store patch of the todo list these blocks leave; empty when it is the one shown. */
export function todosPatch(
  shown: TodoItem[],
  blocks: AgentBlockData[],
  saved: SavedTodos | null,
): { todos?: TodoItem[] } {
  const todos = parseTodosFromBlocks(blocks, saved) ?? saved?.items;
  return todos && !sameTodos(shown, todos) ? { todos } : {};
}

/**
 * The store patch of a later read of the saved list. A read reports no list
 * when no todo call was saved or edited since the previous one: the list shown
 * stands. Which messages are loaded does not change, so neither does
 * `fromMessageId`.
 */
export function refreshedTodosPatch(
  session: { todos: TodoItem[]; savedTodos: SavedTodos | null },
  blocks: AgentBlockData[],
  todos: unknown[] | null | undefined,
): { savedTodos?: SavedTodos; todos?: TodoItem[] } {
  const savedTodos = savedTodosOf({ todos, oldestMessageId: session.savedTodos?.fromMessageId });
  return savedTodos ? { savedTodos, ...todosPatch(session.todos, blocks, savedTodos) } : {};
}

export function sameTodos(a: TodoItem[], b: TodoItem[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (todo, index) =>
        todo.content === b[index].content &&
        todo.status === b[index].status &&
        todo.activeForm === b[index].activeForm,
    )
  );
}

function isTodoCall(block: AgentBlockData): boolean {
  return block.type === "tool_call" && isTodoTool(block.toolName);
}

function isTaskTodoCall(block: AgentBlockData): boolean {
  return block.type === "tool_call" && isTaskTodoTool(block.toolName);
}

/** Whether this block changes the todo list: a todo call, or the result naming a created task. */
export function todoMutationSeen(block: AgentBlockData): boolean {
  return (
    isTodoCall(block) || (block.type === "tool_result" && block.sourceToolName === "TaskCreate")
  );
}

function todoWriteItems(block: AgentBlockData): TodoItem[] | undefined {
  const input = parseToolArgsObject(block.toolArgs || block.content);
  if (!Array.isArray(input?.todos)) return undefined;
  return input.todos.filter(isRecord).map(todoItem);
}

function todoItem(todo: Record<string, unknown>): TodoItem {
  return {
    content: String(todo.content ?? ""),
    status: todo.status as TodoItem["status"],
    activeForm: String(todo.activeForm ?? ""),
  };
}

/**
 * The todo calls and results that count, sub-agents' included, in the order the
 * service saved them. A sub-agent's blocks hang under the call
 * that started it, while its rows interleave with those of the main agent. A
 * block without an id yet keeps its place after the one before it.
 */
function savedOrder(
  blocks: AgentBlockData[],
  counts: (block: AgentBlockData, id: number | null) => boolean,
): AgentBlockData[] {
  const found: { block: AgentBlockData; position: number }[] = [];
  const visit = (siblings: AgentBlockData[], start: number): void => {
    let position = start;
    for (const block of siblings) {
      const id = blockMessageDbId(block);
      position = id ?? position;
      const wanted = block.type === "tool_result" || isTodoCall(block);
      if (wanted && counts(block, id)) found.push({ block, position });
      if (block.childBlocks) visit(block.childBlocks, position);
    }
  };
  visit(blocks, 0);
  return found.toSorted((a, b) => a.position - b.position).map(({ block }) => block);
}

function replayTaskTodos(calls: AgentBlockData[], saved: SavedTodoItem[]): TodoItem[] {
  const taskById = new Map<string, TodoItem>();
  for (const { taskId, ...todo } of saved) {
    if (taskId !== undefined) taskById.set(taskId, todo);
  }
  const createToolUseToTaskId = new Map<string, string>();
  for (const block of calls) {
    if (block.type === "tool_result") {
      handleTaskCreateResult(block, taskById, createToolUseToTaskId);
    } else if (block.toolName === "TaskCreate") {
      handleTaskCreate(block, taskById, createToolUseToTaskId);
    } else if (block.toolName === "TaskUpdate") {
      handleTaskUpdate(block, taskById);
    }
  }
  return [...taskById.values()];
}

function handleTaskCreate(
  block: AgentBlockData,
  taskById: Map<string, TodoItem>,
  createToolUseToTaskId: Map<string, string>,
): void {
  const input = parseToolArgsObject(block.toolArgs || block.content);
  if (!input) return;
  const fallbackId = block.toolUseId ?? block.id;
  const id = stringArg(input, "id", "taskId") ?? fallbackId;
  const content = stringArg(input, "subject", "content") ?? "";
  const activeForm = stringArg(input, "activeForm") ?? "";
  const parsedStatus = todoStatus(input.status);
  const status = parsedStatus && parsedStatus !== "deleted" ? parsedStatus : "pending";
  taskById.set(id, { content, activeForm, status });
  if (block.toolUseId) createToolUseToTaskId.set(block.toolUseId, id);
}

function handleTaskCreateResult(
  block: AgentBlockData,
  taskById: Map<string, TodoItem>,
  createToolUseToTaskId: Map<string, string>,
): void {
  const provisionalId = createToolUseToTaskId.get(block.toolUseId ?? "");
  if (!provisionalId) return;
  const authoritativeId = taskIdFromTaskCreateResult(block.content);
  if (!authoritativeId || authoritativeId === provisionalId) return;
  const todo = taskById.get(provisionalId);
  if (!todo) return;
  // A number handed out again (after `/clear`) replaces the old task, in the
  // place of the new one.
  taskById.delete(authoritativeId);
  taskById.delete(provisionalId);
  taskById.set(authoritativeId, todo);
  createToolUseToTaskId.set(block.toolUseId ?? "", authoritativeId);
}

function handleTaskUpdate(block: AgentBlockData, taskById: Map<string, TodoItem>): void {
  const input = parseToolArgsObject(block.toolArgs || block.content);
  if (!input) return;
  const id = stringArg(input, "taskId", "id");
  if (!id) return;
  const status = todoStatus(input.status);
  if (status === "deleted") {
    taskById.delete(id);
    return;
  }
  const existing = taskById.get(id);
  if (!existing) return;
  taskById.set(id, {
    ...existing,
    content: stringArg(input, "subject", "content") ?? existing.content,
    activeForm: stringArg(input, "activeForm") ?? existing.activeForm,
    status: status ?? existing.status,
  });
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function taskIdFromRecord(input: Record<string, unknown>): string | undefined {
  return stringArg(input, "id", "taskId") ?? nestedTaskId(input.task);
}

function taskIdFromTaskCreateResult(content: string): string | undefined {
  const parsed = parseUnknown(content);
  if (isRecord(parsed)) return taskIdFromRecord(parsed);
  return stringValue(parsed)
    ? taskIdFromTextResult(parsed as string)
    : taskIdFromTextResult(content);
}

function parseUnknown(json: string | undefined): unknown {
  if (!json) return null;
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function taskIdFromTextResult(text: string): string | undefined {
  const match = /\bTask #([^\s:]+) created successfully\b/.exec(text);
  return match?.[1];
}

function nestedTaskId(value: unknown): string | undefined {
  return isRecord(value) ? taskIdFromRecord(value) : undefined;
}

function todoStatus(value: unknown): TodoItem["status"] | "deleted" | undefined {
  return value === "pending" ||
    value === "in_progress" ||
    value === "completed" ||
    value === "deleted"
    ? value
    : undefined;
}
