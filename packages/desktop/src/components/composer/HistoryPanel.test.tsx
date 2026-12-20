import { beforeEach, describe, expect, it, vi } from "vitest";
import { getListProjectsQueryKey } from "@/api/generated";
import { createTestQueryClient, render, screen } from "@/test-utils";
import { usePromptStashStore } from "@/stores/prompt-stash-store";
import { ComposerContextProvider, type ComposerContextValue } from "./ComposerContext";
import { HistoryPanel } from "./HistoryPanel";

function renderPanel(history: string[], onPick = vi.fn(), queryClient = createTestQueryClient()) {
  return render(
    <ComposerContextProvider value={{ projectId: 1 } as ComposerContextValue}>
      <HistoryPanel projectId={1} history={history} onPick={onPick} />
    </ComposerContextProvider>,
    { queryClient },
  );
}

describe("HistoryPanel", () => {
  beforeEach(() => {
    localStorage.clear();
    usePromptStashStore.setState({ byProject: {} });
  });

  it("lists stashed drafts before recent prompts and filters by every word", async () => {
    usePromptStashStore.getState().push(1, "stashed refactor plan");
    const { user } = renderPanel(["fix the invoice bug", "add tests"]);
    expect(screen.getByRole("group", { name: "Stashed drafts" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Recent prompts" })).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "Search prompt history" }), "invoice fix");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.getByRole("option")).toHaveTextContent("fix the invoice bug");
  });

  it("restores the highlighted entry on Enter and consumes a stashed draft", async () => {
    usePromptStashStore.getState().push(1, "half-written idea");
    const onPick = vi.fn();
    const { user } = renderPanel(["older"], onPick);
    await user.type(screen.getByRole("textbox", { name: "Search prompt history" }), "{Enter}");
    expect(onPick).toHaveBeenCalledWith("half-written idea");
    expect(usePromptStashStore.getState().byProject[1]).toEqual([]);
  });

  it("shows the project of another project's conversation", () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(getListProjectsQueryKey(), [{ id: 1, name: "qa" }]);
    const prompt = (project: string) =>
      `like [@@${project} / Old work](cadencr-conversation:feature/45)`;
    queryClient.setQueryData(["conversation-project", 45], null);
    renderPanel([prompt("qa"), prompt("api")], vi.fn(), queryClient);
    const rows = screen.getAllByRole("option").map((row) => row.textContent);
    expect(rows).toEqual(["like Old work", "like api / Old work"]);
  });

  it("shows references by name, finds them by path, and restores the prompt as stored", async () => {
    const onPick = vi.fn();
    const prompt = "/ping read @src/lib/a.ts\nnow";
    const { user } = renderPanel([prompt], onPick);
    const row = screen.getByRole("option");
    expect(row).toHaveTextContent("ping read a.ts now");
    expect(row).not.toHaveTextContent("src/lib");
    expect(screen.getByRole("img", { name: "File src/lib/a.ts" })).toBeInTheDocument();
    await user.type(
      screen.getByRole("textbox", { name: "Search prompt history" }),
      "src/lib{Enter}",
    );
    expect(onPick).toHaveBeenCalledWith(prompt);
  });
});
