import { useState, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { screen } from "@/test-utils";
import type { MeshNode, VirtualSkillPayload } from "@/api/generated";
import type { PromptEditorHandle } from "@/components/prompt-editor/PromptEditor";
import { focusInSkillWizard } from "./skill-wizard-focus";
import { useVirtualSkillWizard } from "./useVirtualSkillWizard";
import { VirtualSkillWizard } from "./VirtualSkillWizard";
import { renderWithQueries, emptyWorkspaceSettings } from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";

const render = renderWithQueries(emptyWorkspaceSettings);
beforeEach(rejectApiRequests);

const { mockUseListVirtualSkills, mockAgentCatalog, mockUseListMeshNodes } = vi.hoisted(() => ({
  mockUseListVirtualSkills: vi.fn(),
  mockAgentCatalog: vi.fn(),
  mockUseListMeshNodes: vi.fn(),
}));

vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useListVirtualSkills: (...args: unknown[]) => mockUseListVirtualSkills(...args),
  useListMeshNodes: (...args: unknown[]) => mockUseListMeshNodes(...args),
}));

vi.mock("@/api/agentRuntime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/agentRuntime")>()),
  useAgentCatalog: () => mockAgentCatalog(),
}));

const SKILLS: VirtualSkillPayload[] = [
  {
    command: "cadencr:review",
    description: "Spawn an independent reviewer session on this worktree",
    details: "Starts a separate, read-only reviewer session.",
    argument_hint: "unstaged (default) or branch",
    parameters: {
      agent: true,
      worktrees: ["same", "new", "project"],
      machine_worktrees: ["pushed", "new", "project"],
      awaits_reply: true,
    },
  },
  {
    command: "cadencr:status",
    description: "Render the live tree",
    details: "Read-only.",
    argument_hint: null,
    parameters: { agent: false, worktrees: [], machine_worktrees: [], awaits_reply: false },
  },
];

function meshNode(overrides: Partial<MeshNode> & Pick<MeshNode, "id" | "name">): MeshNode {
  return {
    arch: "aarch64",
    cadencr_version: "0.18.0",
    headless: false,
    is_self: false,
    linked: true,
    online: true,
    os: "macos",
    urls: [],
    ...overrides,
  };
}

const MESH: MeshNode[] = [
  meshNode({ id: "node-z", name: "Zed box", online: false }),
  meshNode({ id: "node-b", name: "Linux box" }),
  meshNode({ id: "node-a", name: "Studio", is_self: true }),
];

/** The wizard as the composer mounts it, plus what a send would deliver. */
const focusPrompt = vi.fn();
const editorRef = { current: { focus: focusPrompt } as unknown as PromptEditorHandle };

function Harness({ text }: { text: string }): ReactElement {
  const wizard = useVirtualSkillWizard(text);
  const [sent, setSent] = useState("");
  return (
    <>
      <VirtualSkillWizard state={wizard.state} editorRef={editorRef} shortcutsEnabled />
      <button type="button" onClick={() => setSent(wizard.decorate(text))}>
        send
      </button>
      <output data-testid="sent">{sent}</output>
    </>
  );
}

beforeEach(() => {
  focusPrompt.mockReset();
  mockUseListVirtualSkills.mockReturnValue({
    data: SKILLS,
    isLoading: false,
    isError: false,
  });
  mockUseListMeshNodes.mockReturnValue({
    data: MESH,
    error: null,
    isError: false,
    refetch: vi.fn(),
  });
  mockAgentCatalog.mockReturnValue({
    data: { providers: [] },
    isLoading: false,
    isError: false,
  });
});

describe("VirtualSkillWizard", () => {
  it("shows the full description and the spawn controls of a configurable skill", () => {
    render(<Harness text="/cadencr:review branch" />);
    expect(screen.getByRole("region", { name: "Configure /cadencr:review" })).toBeInTheDocument();
    expect(screen.getByText(/Starts a separate, read-only reviewer session\./)).toBeInTheDocument();
    expect(screen.getByText("unstaged (default) or branch")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /the agent picks/i })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Where it works: Same worktree" }),
    ).toBeInTheDocument();
  });

  it("renders nothing for a skill without parameters or a plain prompt", () => {
    const { rerender } = render(<Harness text="/cadencr:status" />);
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
    rerender(<Harness text="review this please" />);
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
  });

  it("waits for a complete skill name: a partial one mounts nothing", () => {
    render(<Harness text="/cadencr:rev" />);
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
    expect(screen.queryByText(/Loading/)).not.toBeInTheDocument();
  });

  it("states that the skill catalog is loading", () => {
    mockUseListVirtualSkills.mockReturnValue({
      data: undefined,
      isLoading: true,
      isError: false,
    });
    render(<Harness text="/cadencr:review" />);
    expect(screen.getByText("Loading /cadencr:review…")).toBeInTheDocument();
  });

  it("writes the chosen worktree into the sent prompt", async () => {
    const user = userEvent.setup();
    render(<Harness text="/cadencr:review branch" />);
    expect(screen.queryByTitle(/Added after the command/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Where it works: Same worktree" }));
    await user.click(await screen.findByRole("menuitem", { name: /New worktree/ }));
    expect(
      screen.getByRole("button", { name: "Where it works: New worktree" }),
    ).toBeInTheDocument();
    // The wizard previews exactly what the send adds.
    expect(screen.getByTitle("Added after the command: --worktree=new")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "send" }));
    expect(screen.getByTestId("sent")).toHaveTextContent("/cadencr:review --worktree=new branch");
  });

  it("says who owns the keys and hands them back to the prompt on Esc", async () => {
    const user = userEvent.setup();
    render(<Harness text="/cadencr:review" />);
    expect(screen.getByText("Configure")).toBeInTheDocument();
    expect(focusInSkillWizard()).toBe(false);

    screen.getByRole("button", { name: "Where it works: Same worktree" }).focus();
    expect(await screen.findByText("Shortcuts set the spawned session")).toBeInTheDocument();
    // The session's own composer shortcuts stand down while the wizard has focus.
    expect(focusInSkillWizard()).toBe(true);

    await user.keyboard("{Escape}");
    expect(focusPrompt).toHaveBeenCalledOnce();
  });

  it("hides the machine choice while the mesh holds only this machine", () => {
    mockUseListMeshNodes.mockReturnValue({
      data: [MESH[2]],
      error: null,
      isError: false,
      refetch: vi.fn(),
    });
    render(<Harness text="/cadencr:review" />);
    expect(screen.queryByRole("combobox", { name: /Runs on/ })).not.toBeInTheDocument();
  });

  it("runs on another machine: its peers, the pushed branch and the flag", async () => {
    const user = userEvent.setup();
    render(<Harness text="/cadencr:review branch" />);
    await user.click(screen.getByRole("combobox", { name: "Runs on: This machine" }));
    const options = await screen.findAllByRole("option");
    // This machine, then the peers that can take it, an offline one last and disabled.
    expect(options.map((option) => option.textContent)).toEqual([
      "StudioThis machine",
      "Linux box",
      "Zed boxoffline",
    ]);
    expect(options[2]).toHaveAttribute("aria-disabled", "true");
    await user.click(options[1]);

    expect(screen.getByRole("combobox", { name: "Runs on: Linux box" })).toBeInTheDocument();
    // The same worktree cannot follow: the pushed branch takes its place.
    expect(
      screen.getByRole("button", { name: "Where it works: Same branch, pushed" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/does not come back from Linux box by itself/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "send" }));
    expect(screen.getByTestId("sent")).toHaveTextContent("/cadencr:review --machine=node-b branch");

    await user.click(screen.getByRole("combobox", { name: "Runs on: Linux box" }));
    await user.click(await screen.findByRole("option", { name: /Studio/ }));
    expect(
      screen.getByRole("button", { name: "Where it works: Same worktree" }),
    ).toBeInTheDocument();
  });

  it("warns when the chosen machine goes offline", async () => {
    const user = userEvent.setup();
    render(<Harness text="/cadencr:review" />);
    await user.click(screen.getByRole("combobox", { name: "Runs on: This machine" }));
    await user.click(await screen.findByRole("option", { name: /Linux box/ }));
    mockUseListMeshNodes.mockReturnValue({
      data: [MESH[2], meshNode({ id: "node-b", name: "Linux box", online: false })],
      error: null,
      isError: false,
      refetch: vi.fn(),
    });
    // The next render reads the refreshed list (react-query re-renders on its own).
    await user.click(screen.getByRole("button", { name: "Where it works: Same branch, pushed" }));
    await user.click(await screen.findByRole("menuitem", { name: /New worktree/ }));
    expect(
      screen.getByText("Linux box cannot take the session right now (offline)."),
    ).toBeInTheDocument();
  });
});
