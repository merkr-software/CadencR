import {
  PROJECT_MCP_ENABLED_SETTING_KEY,
  WORKSPACE_MCP_ENABLED_SETTING_KEY,
} from "@/lib/mcp-settings";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRef } from "react";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { AxiosError, AxiosHeaders } from "axios";
import { screen, act, fireEvent, waitFor } from "@/test-utils";
import {
  getFeature,
  getGetFeatureQueryKey,
  getGetProjectSettingsQueryKey,
  type Feature,
} from "@/api/generated";
import { tabMovesFocus } from "../agent-prompt-focus";
import { PromptEditor, type PromptEditorHandle } from "./PromptEditor";
import type { PromptCommandPolicy } from "@/lib/prompt-command-policy";
import { renderWithQueries, unsetSettings } from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";

const render = renderWithQueries(
  unsetSettings(WORKSPACE_MCP_ENABLED_SETTING_KEY, PROJECT_MCP_ENABLED_SETTING_KEY),
);
beforeEach(rejectApiRequests);

const SLASH_ANYWHERE_POLICY: PromptCommandPolicy = {
  slashCommandPlacement: "anywhere",
  skillReferenceTrigger: "slash",
  userShell: true,
};
const SLASH_AT_START_POLICY: PromptCommandPolicy = {
  slashCommandPlacement: "prompt_start",
  skillReferenceTrigger: "slash",
  userShell: true,
};
const DOLLAR_SKILLS_POLICY: PromptCommandPolicy = {
  slashCommandPlacement: "prompt_start",
  skillReferenceTrigger: "dollar",
  userShell: true,
};

vi.mock("@/hooks/useDebouncedValue", () => ({
  useDebouncedValue: <T,>(value: T): T => value,
}));

/** What the mocked `@` file search answers (it only runs with a mention project). */
const fileSearch = vi.hoisted(() => ({
  result: { data: undefined, error: null, isFetching: false } as {
    data: unknown;
    error: unknown;
    isFetching: boolean;
  },
}));

/** The service's answer when the project folder can't be listed. */
function rootUnreadable(): AxiosError {
  const config = { headers: new AxiosHeaders() };
  return new AxiosError("Conflict", "ERR_BAD_REQUEST", config, null, {
    data: { error: "Can't list files", code: "FILE_SEARCH_ROOT_UNREADABLE" },
    status: 409,
    statusText: "Conflict",
    headers: {},
    config,
  });
}

vi.mock("@/api/generated", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/generated")>();
  return {
    ...actual,
    getFeature: vi.fn(actual.getFeature),
    useFileSearch: vi.fn(() => fileSearch.result),
    useListConversationReferences: vi.fn(() => ({
      data: [
        {
          feature_id: 42,
          feature_title: "Authentication work",
          project_id: 3,
          project_name: "Cadencr",
          feature_status: "active",
          last_message_at: "2026-11-01 10:00:00",
        },
      ],
      isLoading: false,
      isFetching: false,
      isError: false,
      error: null,
    })),
  };
});

const REFERENCE_PROMPT = "Read [@@Cadencr / Authentication work](cadencr-conversation:feature/42)";

/**
 * Seeded entries must outlive their observers: the test client's `gcTime: 0`
 * would drop them while a cleared chip waits for undo to bring it back.
 */
function clientWithReferencedProject(): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  client.setQueryData(getGetFeatureQueryKey(42), { id: 42, project_id: 3 } as Feature);
  client.setQueryData(getGetProjectSettingsQueryKey(3), [{ key: "color", value: "e11d48" }]);
  return client;
}

function referenceChip(): HTMLElement | null {
  return screen
    .getByRole("textbox")
    .querySelector<HTMLElement>('[data-prompt-reference="conversation"]');
}

describe("PromptEditor", () => {
  it("renders with placeholder text", () => {
    render(<PromptEditor placeholder="Type here..." />);
    expect(screen.getByText("Type here...")).toBeInTheDocument();
  });

  it.each(["terminal", "rail"])(
    "resolves the %s caret outside a conversation composer",
    (chassis) => {
      const sheet = document.createElement("style");
      sheet.textContent = readFileSync(join(process.cwd(), "src/theme-terminal.css"), "utf8");
      document.head.append(sheet);
      const root = document.documentElement;
      try {
        root.dataset.chassis = chassis;
        render(<PromptEditor placeholder="Type here..." />);
        const input = screen.getByRole("textbox");
        input.style.setProperty("--prompt-marker", "#2db47d");
        const style = getComputedStyle(input);
        expect(style.getPropertyValue("caret-shape")).toBe(chassis === "terminal" ? "block" : "");
        expect(style.getPropertyValue("caret-color")).toBe(chassis === "terminal" ? "#2db47d" : "");
      } finally {
        delete root.dataset.chassis;
        sheet.remove();
      }
    },
  );

  it("refuses typing while disabled and accepts it again once re-enabled", () => {
    const { rerender } = render(<PromptEditor disabled />);
    expect(screen.getByRole("textbox")).toHaveAttribute("contenteditable", "false");

    rerender(<PromptEditor />);
    expect(screen.getByRole("textbox")).toHaveAttribute("contenteditable", "true");

    rerender(<PromptEditor disabled />);
    expect(screen.getByRole("textbox")).toHaveAttribute("contenteditable", "false");
  });

  it("leaves Shift+Tab to the composer's shortcut, even when reached with Tab", () => {
    render(<PromptEditor />);
    const prompt = screen.getByRole("textbox");
    fireEvent.keyDown(window, { key: "Tab" });
    prompt.focus();
    expect(prompt).toHaveFocus();
    const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true });
    expect(tabMovesFocus(event, null)).toBe(false);
  });

  it("does not format markdown syntax as rich text", async () => {
    const onChange = vi.fn();
    const ref = createRef<PromptEditorHandle>();
    render(<PromptEditor ref={ref} onChange={onChange} />);

    await act(async () => {
      ref.current!.setText("**bold** and _italic_");
    });

    // The raw text should be preserved as-is, not converted to formatted text
    const lastCall = onChange.mock.calls[onChange.mock.calls.length - 1][0];
    expect(lastCall).toContain("**bold**");
    expect(lastCall).toContain("_italic_");
  });

  it("returns raw text from getText()", async () => {
    const ref = createRef<PromptEditorHandle>();
    render(<PromptEditor ref={ref} />);

    await act(async () => {
      ref.current!.setText("# heading **bold**");
    });

    const text = ref.current!.getText();
    expect(text).toBe("# heading **bold**");
  });

  it("initializes with initialText", () => {
    const ref = createRef<PromptEditorHandle>();
    render(<PromptEditor ref={ref} initialText="hello world" />);

    expect(ref.current!.getText()).toBe("hello world");
  });

  it("clears editor content", async () => {
    const ref = createRef<PromptEditorHandle>();
    render(<PromptEditor ref={ref} initialText="some text" />);

    await act(async () => {
      ref.current!.clear();
    });

    expect(ref.current!.getText()).toBe("");
  });

  it("hides a leading bang while preserving shell command serialization", async () => {
    const ref = createRef<PromptEditorHandle>();
    render(<PromptEditor ref={ref} promptCommandPolicy={SLASH_AT_START_POLICY} />);

    await act(async () => {
      ref.current!.setText("!printf shell-ok");
    });

    const prefix = screen.getByRole("textbox").querySelector('[data-shell-command-prefix="true"]');
    expect(prefix).not.toBeNull();
    expect(prefix).toHaveClass("w-0", "text-transparent");
    expect(ref.current!.getText()).toBe("!printf shell-ok");
  });

  it("clears shell mode without clearing the command", async () => {
    const ref = createRef<PromptEditorHandle>();
    const onChange = vi.fn();
    render(
      <PromptEditor ref={ref} onChange={onChange} promptCommandPolicy={SLASH_AT_START_POLICY} />,
    );

    await act(async () => {
      ref.current!.setText("!git status --short");
    });
    await act(async () => {
      ref.current!.clearShellCommandMode();
    });

    expect(ref.current!.getText()).toBe("git status --short");
    expect(
      screen.getByRole("textbox").querySelector('[data-shell-command-prefix="true"]'),
    ).toBeNull();
    expect(onChange).toHaveBeenLastCalledWith("git status --short");
  });

  it("shows a shell-specific placeholder for a bare bang", async () => {
    const ref = createRef<PromptEditorHandle>();
    render(<PromptEditor ref={ref} promptCommandPolicy={SLASH_AT_START_POLICY} />);

    await act(async () => {
      ref.current!.setText("!");
    });

    expect(screen.getByText("Type a shell command…")).toBeInTheDocument();
    expect(screen.getByRole("textbox")).toHaveClass("text-transparent", "caret-primary");
    expect(ref.current!.getText()).toBe("!");

    await act(async () => {
      ref.current!.clearShellCommandMode();
    });
    expect(ref.current!.getText()).toBe("");
    expect(screen.queryByText("Type a shell command…")).not.toBeInTheDocument();
  });

  it("leaves bangs outside the first character as ordinary prompt text", async () => {
    const ref = createRef<PromptEditorHandle>();
    render(<PromptEditor ref={ref} />);

    await act(async () => {
      ref.current!.setText("explain !important");
    });

    expect(ref.current!.getText()).toBe("explain !important");
    expect(
      screen.getByRole("textbox").querySelector('[data-shell-command-prefix="true"]'),
    ).toBeNull();
  });

  it("leaves a leading bang visible when user shell commands are unsupported", async () => {
    const ref = createRef<PromptEditorHandle>();
    render(<PromptEditor ref={ref} />);

    await act(async () => {
      ref.current!.setText("!printf ordinary-text");
    });

    expect(ref.current!.getText()).toBe("!printf ordinary-text");
    expect(
      screen.getByRole("textbox").querySelector('[data-shell-command-prefix="true"]'),
    ).toBeNull();
  });

  it("restores the visible bang when switching to an unsupported provider", async () => {
    const ref = createRef<PromptEditorHandle>();
    const { rerender } = render(
      <PromptEditor ref={ref} promptCommandPolicy={SLASH_AT_START_POLICY} />,
    );
    await act(async () => {
      ref.current!.setText("!printf ordinary-text");
    });

    await act(async () => {
      rerender(<PromptEditor ref={ref} />);
    });

    expect(ref.current!.getText()).toBe("!printf ordinary-text");
    expect(
      screen.getByRole("textbox").querySelector('[data-shell-command-prefix="true"]'),
    ).toBeNull();
  });

  it("preserves multiline text as separate paragraphs", async () => {
    const ref = createRef<PromptEditorHandle>();
    render(<PromptEditor ref={ref} />);

    await act(async () => {
      ref.current!.setText("first line\n\nthird line");
    });

    expect(ref.current!.getText()).toBe("first line\n\nthird line");
    expect(screen.getByRole("textbox").querySelectorAll("p")).toHaveLength(3);
  });

  it("uses history navigation when the DOM caret is at the true start", async () => {
    const ref = createRef<PromptEditorHandle>();
    const onArrowUp = vi.fn(() => null);
    render(<PromptEditor ref={ref} onArrowUp={onArrowUp} />);

    await act(async () => {
      ref.current!.setText("first line\nsecond line");
    });

    const firstTextNode = screen
      .getByRole("textbox")
      .querySelector('[data-lexical-text="true"]')?.firstChild;
    expect(firstTextNode).not.toBeNull();

    const selection = window.getSelection();
    const range = document.createRange();
    range.setStart(firstTextNode!, 0);
    range.collapse(true);
    selection?.removeAllRanges();
    selection?.addRange(range);

    fireEvent.keyDown(screen.getByRole("textbox"), { key: "ArrowUp" });

    expect(onArrowUp).toHaveBeenCalledTimes(1);
  });

  it("reports multiline changes without extra blank lines", async () => {
    const onChange = vi.fn();
    const ref = createRef<PromptEditorHandle>();
    render(<PromptEditor ref={ref} onChange={onChange} />);

    await act(async () => {
      ref.current!.setText("first line\nsecond line");
    });

    const lastCall = onChange.mock.calls[onChange.mock.calls.length - 1]?.[0];
    expect(lastCall).toBe("first line\nsecond line");
  });

  it("can be another field than a message: its own name, and no menus", async () => {
    const ref = createRef<PromptEditorHandle>();
    render(
      <PromptEditor ref={ref} label="Description" localReferences={false} commandMenus={false} />,
    );
    expect(screen.getByRole("textbox", { name: "Description" })).toBeInTheDocument();
    for (const text of ["/", "@", "@@"]) {
      await act(async () => ref.current?.setText(text));
      expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
      expect(screen.queryByText(/commands/i)).not.toBeInTheDocument();
    }
  });

  it("shows slash command loading state before commands arrive", async () => {
    const ref = createRef<PromptEditorHandle>();
    render(<PromptEditor ref={ref} slashCommands={[]} slashCommandsLoading />);

    await act(async () => {
      ref.current!.setText("/");
    });

    expect(screen.getByText(/loading commands/i)).toBeInTheDocument();
  });

  it("shows matching custom commands beyond the builtin result cap", async () => {
    const ref = createRef<PromptEditorHandle>();
    const slashCommands = [
      ...Array.from({ length: 25 }, (_, index) => ({
        name: `builtin-${index}`,
        description: "Builtin command",
        kind: "command" as const,
      })),
      {
        name: "superpowers:brainstorming",
        description: "Brainstorm with superpowers",
        kind: "command" as const,
      },
    ];
    render(<PromptEditor ref={ref} slashCommands={slashCommands} slashCommandsLoading={false} />);

    await act(async () => {
      ref.current!.setText("/brain");
    });

    expect(screen.getByText("/superpowers:brainstorming")).toBeInTheDocument();
  });

  it("shows skill suggestions when $ appears mid-prompt", async () => {
    const ref = createRef<PromptEditorHandle>();
    const slashCommands = [
      {
        name: "superpowers:brainstorming",
        description: "Brainstorm with superpowers",
        kind: "skill" as const,
      },
    ];
    render(
      <PromptEditor
        ref={ref}
        slashCommands={slashCommands}
        slashCommandsLoading={false}
        promptCommandPolicy={DOLLAR_SKILLS_POLICY}
      />,
    );

    await act(async () => {
      ref.current!.setText("first do this then $brain");
    });

    // Skills ($) can be referenced anywhere in the prompt, not just at the start.
    expect(screen.getByText("$superpowers:brainstorming")).toBeInTheDocument();
  });

  it("does not show command suggestions when / appears mid-prompt", async () => {
    const ref = createRef<PromptEditorHandle>();
    const slashCommands = [
      {
        name: "superpowers:brainstorming",
        description: "Brainstorm with superpowers",
        kind: "command" as const,
      },
    ];
    render(
      <PromptEditor
        ref={ref}
        slashCommands={slashCommands}
        slashCommandsLoading={false}
        promptCommandPolicy={SLASH_AT_START_POLICY}
      />,
    );

    await act(async () => {
      ref.current!.setText("first do this then /brain");
    });

    // Slash commands (/) only trigger at the very start of the prompt.
    expect(screen.queryByText("/superpowers:brainstorming")).not.toBeInTheDocument();
  });

  it("shows Claude slash commands mid-prompt", async () => {
    const ref = createRef<PromptEditorHandle>();
    const slashCommands = [
      {
        name: "review",
        description: "Review the current changes",
        kind: "command" as const,
      },
      {
        name: "cadencr:review",
        description: "Run the Cadencr review workflow",
        kind: "cadencr" as const,
      },
    ];
    render(
      <PromptEditor
        ref={ref}
        slashCommands={slashCommands}
        slashCommandsLoading={false}
        promptCommandPolicy={SLASH_ANYWHERE_POLICY}
      />,
    );

    await act(async () => {
      ref.current!.setText("please /rev");
    });

    expect(screen.getByText("/review")).toBeInTheDocument();
    expect(screen.queryByText("/cadencr:review")).not.toBeInTheDocument();
  });

  it.each([
    ["slash anywhere", SLASH_ANYWHERE_POLICY],
    ["slash at start", SLASH_AT_START_POLICY],
  ])("does not offer dollar skills with %s policy", async (_name, promptCommandPolicy) => {
    const ref = createRef<PromptEditorHandle>();
    const slashCommands = [
      {
        name: "review",
        description: "Review the current changes",
        kind: "skill" as const,
      },
    ];
    render(
      <PromptEditor
        ref={ref}
        slashCommands={slashCommands}
        slashCommandsLoading={false}
        promptCommandPolicy={promptCommandPolicy}
      />,
    );

    await act(async () => {
      ref.current!.setText("please $rev");
    });

    expect(screen.queryByText("$review")).not.toBeInTheDocument();
  });

  it("keeps Codex skills out of the slash-command menu", async () => {
    const ref = createRef<PromptEditorHandle>();
    const slashCommands = [
      { name: "review-command", description: "Command", kind: "command" as const },
      { name: "review-skill", description: "Skill", kind: "skill" as const },
    ];
    render(
      <PromptEditor
        ref={ref}
        slashCommands={slashCommands}
        slashCommandsLoading={false}
        promptCommandPolicy={DOLLAR_SKILLS_POLICY}
      />,
    );

    await act(async () => {
      ref.current!.setText("/review");
    });

    expect(screen.getByText("/review-command")).toBeInTheDocument();
    expect(screen.queryByText("/review-skill")).not.toBeInTheDocument();
  });

  it.each([
    ["slash anywhere", SLASH_ANYWHERE_POLICY, "please /rev", "command", "please /review "],
    ["slash at start", SLASH_AT_START_POLICY, "/rev", "command", "/review "],
    ["dollar skill", DOLLAR_SKILLS_POLICY, "use $rev", "skill", "use $review "],
  ] as const)(
    "serializes a selected %s suggestion",
    async (_name, promptCommandPolicy, input, kind, expected) => {
      const ref = createRef<PromptEditorHandle>();
      render(
        <PromptEditor
          ref={ref}
          slashCommands={[{ name: "review", description: "Review changes", kind }]}
          slashCommandsLoading={false}
          promptCommandPolicy={promptCommandPolicy}
        />,
      );

      await act(async () => {
        ref.current!.setText(input);
      });
      await act(async () => {
        fireEvent.mouseDown(screen.getByRole("option"));
      });

      expect(ref.current!.getText()).toBe(expected);
    },
  );

  it("closes an open menu when the command policy changes", async () => {
    const ref = createRef<PromptEditorHandle>();
    const onArrowDown = vi.fn(() => null);
    const props = {
      ref,
      onArrowDown,
      slashCommands: [{ name: "review", description: "Review changes", kind: "skill" as const }],
      slashCommandsLoading: false,
    };
    const { rerender } = render(
      <PromptEditor {...props} promptCommandPolicy={SLASH_AT_START_POLICY} />,
    );

    await act(async () => {
      ref.current!.setText("/rev");
    });
    expect(screen.getByText("/review")).toBeInTheDocument();

    rerender(<PromptEditor {...props} promptCommandPolicy={DOLLAR_SKILLS_POLICY} />);
    expect(screen.queryByText("/review")).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "ArrowDown" });

    expect(onArrowDown).toHaveBeenCalledOnce();
  });

  it("selects a conversation with @@ and serializes its stable feature reference", async () => {
    const ref = createRef<PromptEditorHandle>();
    render(<PromptEditor ref={ref} mentionFeatureId={7} />, {
      queryClient: clientWithReferencedProject(),
    });

    await act(async () => {
      ref.current!.setText("Compare @@auth");
    });
    await act(async () => {
      fireEvent.mouseDown(await screen.findByRole("option"));
    });

    expect(ref.current!.getText()).toBe(
      "Compare [@@Cadencr / Authentication work](cadencr-conversation:feature/42) ",
    );
    expect(referenceChip()).not.toBeNull();
  });

  it("reads the query around the caret, though its marks are drawn as they are typed", async () => {
    const path = "src/__tests__/a.ts";
    fileSearch.result = {
      data: {
        files: [{ path, is_dir: false, positions: [] }],
        skipped_entries: 0,
        invalid_ignore_rules: 0,
      },
      error: null,
      isFetching: false,
    };
    const ref = createRef<PromptEditorHandle>();
    render(<PromptEditor ref={ref} mentionProjectId={3} mentionFeatureId={7} />);
    await act(async () => {
      ref.current!.setText("**see** @__tests__");
    });
    await act(async () => {
      fireEvent.mouseDown(await screen.findByRole("option"));
    });
    expect(ref.current!.getText()).toBe(`**see** @${path} `);
    fileSearch.result = { data: undefined, error: null, isFetching: false };
  });

  it("opens @ on a file search failure and keeps it while the next query runs", async () => {
    fileSearch.result = { data: undefined, error: rootUnreadable(), isFetching: false };
    const ref = createRef<PromptEditorHandle>();
    render(<PromptEditor ref={ref} mentionProjectId={3} mentionFeatureId={7} />);

    await act(async () => {
      ref.current!.setText("See @src");
    });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The project folder can't be read");

    fileSearch.result = { data: undefined, error: null, isFetching: true };
    await act(async () => {
      ref.current!.setText("See @srcx");
    });
    // The same node: the menu neither closed nor announced the alert again.
    expect(screen.getByRole("alert")).toBe(alert);
    fileSearch.result = { data: undefined, error: null, isFetching: false };
  });

  it("never sends from under the @ failure alert: Esc closes it, then Enter sends", async () => {
    fileSearch.result = { data: undefined, error: rootUnreadable(), isFetching: false };
    const onEnterSend = vi.fn(() => true);
    const ref = createRef<PromptEditorHandle>();
    render(
      <PromptEditor
        ref={ref}
        mentionProjectId={3}
        mentionFeatureId={7}
        onEnterSend={onEnterSend}
      />,
    );
    await act(async () => {
      ref.current!.setText("@gu");
    });
    await screen.findByRole("alert");
    const textbox = screen.getByRole("textbox");

    fireEvent.keyDown(textbox, { key: "Enter" });
    fireEvent.keyDown(textbox, { key: "Tab" });

    expect(onEnterSend).not.toHaveBeenCalled();
    expect(ref.current!.getText()).toBe("@gu");
    // Nothing to insert: the footer offers only Esc.
    expect(screen.queryByText("insert")).not.toBeInTheDocument();
    expect(screen.getByText("close")).toBeInTheDocument();

    fireEvent.keyDown(textbox, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    fireEvent.keyDown(textbox, { key: "Enter" });

    expect(onEnterSend).toHaveBeenCalledOnce();
    fileSearch.result = { data: undefined, error: null, isFetching: false };
  });

  it("still sends with Enter when @ matched nothing and its menu stayed closed", async () => {
    fileSearch.result = {
      data: { files: [], skipped_entries: 0, invalid_ignore_rules: 0 },
      error: null,
      isFetching: false,
    };
    const onEnterSend = vi.fn(() => true);
    const ref = createRef<PromptEditorHandle>();
    render(
      <PromptEditor
        ref={ref}
        mentionProjectId={3}
        mentionFeatureId={7}
        onEnterSend={onEnterSend}
      />,
    );
    await act(async () => {
      ref.current!.setText("Ask @nobody");
    });
    expect(screen.queryByRole("listbox", { name: "Files" })).not.toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });

    expect(onEnterSend).toHaveBeenCalledOnce();
    fileSearch.result = { data: undefined, error: null, isFetching: false };
  });

  it("restores serialized conversation references as editor tokens", async () => {
    // The text is still a reference when its conversation has been deleted.
    vi.mocked(getFeature).mockRejectedValueOnce(new Error("Conversation no longer available"));
    const ref = createRef<PromptEditorHandle>();
    render(<PromptEditor ref={ref} />);
    await act(async () => {
      ref.current!.setText(REFERENCE_PROMPT);
    });
    expect(getFeature).toHaveBeenCalledWith(42, expect.any(AbortSignal));
    expect(referenceChip()).not.toBeNull();
    expect(ref.current!.getText()).toBe(REFERENCE_PROMPT);
  });

  it("marks a conversation reference with its project's badge", async () => {
    const ref = createRef<PromptEditorHandle>();
    render(<PromptEditor ref={ref} />, { queryClient: clientWithReferencedProject() });
    await act(async () => {
      ref.current!.setText(REFERENCE_PROMPT);
    });
    const chip = referenceChip();
    expect(chip).toHaveTextContent(/^Authentication work$/);
    expect(chip?.style.getPropertyValue("--prompt-reference-color")).toBe("#e11d48");
    expect(ref.current!.getText()).toBe(REFERENCE_PROMPT);
  });

  it("paints the badge again when undo restores a chip within one render batch", async () => {
    const ref = createRef<PromptEditorHandle>();
    render(<PromptEditor ref={ref} />, { queryClient: clientWithReferencedProject() });
    await act(async () => {
      ref.current!.setText(REFERENCE_PROMPT);
    });
    const original = referenceChip();
    expect(original?.style.getPropertyValue("--prompt-reference-color")).toBe("#e11d48");
    // Same node key, new element, and no render in between: only the revision
    // counter tells the badge to repaint.
    await act(async () => {
      ref.current!.clear();
      // Lexical commits the clear in a microtask; React renders only after `act`.
      await Promise.resolve();
      expect(referenceChip()).toBeNull();
      // Lexical reads the platform: Cmd+Z where jsdom reports a Mac, else Ctrl+Z.
      const modifier = /Mac/.test(navigator.platform) ? "metaKey" : "ctrlKey";
      fireEvent.keyDown(screen.getByRole("textbox"), { key: "z", code: "KeyZ", [modifier]: true });
    });
    const restored = referenceChip();
    expect(restored).not.toBe(original);
    expect(restored?.style.getPropertyValue("--prompt-reference-color")).toBe("#e11d48");
  });
});
