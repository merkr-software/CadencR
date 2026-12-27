import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent } from "@testing-library/react";
import { render, screen } from "@/test-utils";
import type { TodoItem } from "@/types/agent";
import { currentTodoIndex, TodoScrollList } from "./TodoScrollList";

const LINE = 24;
const HEIGHT = 240;

/** `total` todos: the first `done` completed, then one under way unless `active` is false. */
function todoList(total: number, done: number, active = true): TodoItem[] {
  return Array.from({ length: total }, (_, index) => ({
    content: `Task ${index + 1}`,
    activeForm: `Doing task ${index + 1}`,
    status: index < done ? "completed" : active && index === done ? "in_progress" : "pending",
  }));
}

describe("currentTodoIndex", () => {
  it("is the todo under way, else the next one to do, else the last one", () => {
    expect(currentTodoIndex(todoList(48, 30))).toBe(30);
    expect(currentTodoIndex(todoList(48, 30, false))).toBe(30);
    expect(currentTodoIndex(todoList(48, 48))).toBe(47);
  });

  it("prefers the todo under way to an earlier one left to do", () => {
    const todos = todoList(10, 2, false);
    todos[6] = { ...todos[6], status: "in_progress" };
    expect(currentTodoIndex(todos)).toBe(6);
  });
});

describe("TodoScrollList", () => {
  // jsdom lays nothing out: every line is 24px tall in a 240px scroller.
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.parentElement ? [...this.parentElement.children].indexOf(this) * LINE : 0;
    });
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(HEIGHT);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(48 * LINE);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const scroller = (): HTMLElement => screen.getByRole("group", { name: "Tasks" });

  it("opens on the todo under way, the two before it above", () => {
    render(<TodoScrollList todos={todoList(48, 30)} onInteract={vi.fn()} />);
    expect(scroller().scrollTop).toBe(28 * LINE);
  });

  it("stays at the top while the first todos are under way", () => {
    render(<TodoScrollList todos={todoList(48, 1)} onInteract={vi.fn()} />);
    expect(scroller().scrollTop).toBe(0);
  });

  it("finds the todo under way again when the popover learns its height, unless scrolled", () => {
    const resized: ((entries: []) => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: (entries: []) => void) {
          resized.push(callback);
        }
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      },
    );
    render(<TodoScrollList todos={todoList(48, 30)} onInteract={vi.fn()} />);
    scroller().scrollTop = 0;
    for (const notify of resized) notify([]);
    expect(scroller().scrollTop).toBe(28 * LINE);

    fireEvent.wheel(scroller());
    scroller().scrollTop = 0;
    for (const notify of resized) notify([]);
    expect(scroller().scrollTop).toBe(0);
  });

  it("follows the todo under way until the user scrolls", () => {
    const onInteract = vi.fn();
    const { rerender } = render(
      <TodoScrollList todos={todoList(48, 30)} onInteract={onInteract} />,
    );
    rerender(<TodoScrollList todos={todoList(48, 31)} onInteract={onInteract} />);
    expect(scroller().scrollTop).toBe(29 * LINE);
    expect(onInteract).not.toHaveBeenCalled();

    fireEvent.wheel(scroller());
    scroller().scrollTop = 0;
    rerender(<TodoScrollList todos={todoList(48, 32)} onInteract={onInteract} />);
    expect(scroller().scrollTop).toBe(0);
    expect(onInteract).toHaveBeenCalled();
  });
});
