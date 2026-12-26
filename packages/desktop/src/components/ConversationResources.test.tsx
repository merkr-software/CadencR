import { AxiosError } from "axios";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useRowDetailsStore } from "@/stores/row-details-store";
import { fireEvent, render, screen } from "@/test-utils";
import {
  useListFeatureResources,
  type FeatureResources,
  type ProcessResources,
} from "@/api/generated";
import type { ProcessGroup } from "@/lib/process-usage";
import { ConversationResources, foldGroups } from "./ConversationResources";

vi.mock("@/api/generated", () => ({ useListFeatureResources: vi.fn() }));

const MB = 1024 ** 2;

let nextPid = 100;

function process(
  name: string,
  cpu: number,
  megabytes: number,
  source: ProcessResources["source"] = "agent_child",
): ProcessResources {
  nextPid += 1;
  return { pid: nextPid, name, source, cpu_percent: cpu, memory_bytes: megabytes * MB };
}

function resources(featureId: number, processes: ProcessResources[]): FeatureResources {
  return {
    feature_id: featureId,
    title: `Conversation ${featureId}`,
    project_id: 1,
    project_name: "web",
    processes,
  };
}

function answer(result: { data?: FeatureResources[]; error?: Error }): void {
  vi.mocked(useListFeatureResources).mockReturnValue({
    data: result.data,
    error: result.error ?? null,
    isError: result.error !== undefined,
  } as ReturnType<typeof useListFeatureResources>);
}

const show = () => render(<ConversationResources featureId={5} agent="Claude" />);

function rowTexts(): (string | null)[][] {
  return screen
    .getAllByRole("row")
    .map((row) => [...row.querySelectorAll("th, td")].map((cell) => cell.textContent));
}

describe("ConversationResources", () => {
  beforeEach(() => {
    vi.mocked(useListFeatureResources).mockReset();
    useRowDetailsStore.setState({ processesShown: true });
  });

  it("unfolds the total into each process and where it comes from", () => {
    useRowDetailsStore.setState({ processesShown: false });
    answer({
      data: [
        resources(5, [
          process("zsh", 0, 4, "terminal"),
          process("claude", 3.2, 410, "agent"),
          process("rustc", 212.4, 1043),
          process("rustc", 100, 800),
          process("node vite.js", 0.2, 96, "detached"),
        ]),
      ],
    });
    show();

    const total = screen.getByRole("button", { name: "CPU 316% Memory 2.3 GB" });
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    fireEvent.click(total);
    expect(total).toHaveAttribute("aria-expanded", "true");
    expect(rowTexts()).toEqual([
      ["Process", "CPU", "Memory"],
      ["rustc ×2", "312%", "1.8 GB"],
      ["claude", "3%", "410 MB"],
      ["node vite.js detached", "0%", "96 MB"],
      ["zsh terminal", "0%", "4 MB"],
    ]);
  });

  it("compares it with nothing while no other conversation runs", () => {
    answer({ data: [resources(5, [process("claude", 1, 200, "agent")])] });
    show();
    expect(screen.queryByText("All conversations")).not.toBeInTheDocument();
  });

  it("sets the conversation against all of them when several run", () => {
    answer({
      data: [
        resources(5, [process("claude", 10, 200, "agent")]),
        resources(6, [process("codex", 40, 300, "agent")]),
      ],
    });
    show();
    expect(rowTexts().at(-1)).toEqual(["All conversations", "50%", "500 MB"]);
    expect(screen.queryByText("codex")).not.toBeInTheDocument();
  });

  it("says when nothing runs, even if other conversations do", () => {
    answer({ data: [resources(6, [process("codex", 40, 300)])] });
    show();
    expect(screen.getByText("No running process")).toBeInTheDocument();
  });

  it("shows a loading state before the first measure", () => {
    answer({});
    show();
    expect(screen.getByRole("status", { name: "Measuring CPU and memory" })).toBeInTheDocument();
  });

  it("reports a failed measure instead of the last figures", () => {
    answer({ data: [resources(5, [process("claude", 1, 200)])], error: new Error("no table") });
    show();
    expect(screen.getByText("no table")).toBeInTheDocument();
    expect(screen.queryByText("claude")).not.toBeInTheDocument();
  });
});

describe("foldGroups", () => {
  it("keeps the last figures through a lost connection, which the footer reports", () => {
    const error = new AxiosError("Network Error", "ERR_NETWORK");
    answer({ data: [resources(5, [process("claude", 1, 200)])], error });
    const { unmount } = show();
    expect(screen.getByText("claude")).toBeInTheDocument();
    expect(screen.queryByText("Network Error")).not.toBeInTheDocument();
    unmount();

    answer({ error });
    show();
    expect(screen.getByRole("status")).toBeInTheDocument();
  });

  it("keeps five groups and folds the lighter ones past that", () => {
    const group = (name: string, count: number): ProcessGroup => ({
      name,
      source: "agent_child",
      count,
      cpu_percent: count,
      memory_bytes: 10 * MB,
    });
    const five = ["a", "b", "c", "d", "e"].map((name) => group(name, 1));
    expect(foldGroups(five)).toEqual({ shown: five, others: null });

    const { shown, others } = foldGroups([...five, group("f", 3)]);
    expect(shown.map((entry) => entry.name)).toEqual(["a", "b", "c", "d"]);
    expect(others).toEqual({ count: 4, cpu_percent: 4, memory_bytes: 20 * MB });
  });
});
