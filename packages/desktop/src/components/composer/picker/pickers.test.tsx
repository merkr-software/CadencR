import { act, type ReactElement } from "react";
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { PlainTextPlugin } from "@lexical/react/LexicalPlainTextPlugin";
import { AxiosError, AxiosHeaders, type AxiosRequestConfig } from "axios";
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  type LexicalEditor,
} from "lexical";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as client from "@/api/client";
import { getWorkspaceSettingsQueryKey } from "@/api/settings";
import { ConversationReferenceNode } from "@/components/prompt-editor/nodes/ConversationReferenceNode";
import { MentionNode } from "@/components/prompt-editor/nodes/MentionNode";
import { SlashCommandNode } from "@/components/prompt-editor/nodes/SlashCommandNode";
import { ConversationReferencePlugin } from "@/components/prompt-editor/plugins/ConversationReferencePlugin";
import { KeyboardShortcutsPlugin } from "@/components/prompt-editor/plugins/KeyboardShortcutsPlugin";
import { MentionPlugin } from "@/components/prompt-editor/plugins/MentionPlugin";
import { SlashCommandPlugin } from "@/components/prompt-editor/plugins/SlashCommandPlugin";
import type { PromptEditorSyntax } from "@/components/prompt-editor/prompt-command-syntax";
import {
  PROJECT_MCP_ENABLED_SETTING_KEY,
  WORKSPACE_MCP_ENABLED_SETTING_KEY,
} from "@/lib/mcp-settings";
import type { SlashCommand } from "@/lib/slash-command";
import { renderWithQueries, seedQuery } from "@/test-fixtures/render-with-queries";
import { fireEvent, screen, waitFor } from "@/test-utils";

const FILES = "/api/editor/search";
const CONVERSATIONS = "/api/sessions/conversation-references";

/** Requests the service has not answered yet, by path and query. */
const waiting = new Map<string, PromiseWithResolvers<unknown>>();

function requestKey(url: string, query: string): string {
  return `${url}?${query}`;
}

async function asked(url: string, query: string): Promise<string> {
  const key = requestKey(url, query);
  await waitFor(() => expect([...waiting.keys()]).toContain(key));
  return key;
}

async function answer(url: string, query: string, data: unknown): Promise<void> {
  const key = await asked(url, query);
  await act(async () => {
    waiting.get(key)?.resolve(data);
    waiting.delete(key);
    await Promise.resolve();
  });
}

/** For a search the picker may have dropped before asking. */
async function answerIfAsked(query: string, data: unknown): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    waiting.get(requestKey(FILES, query))?.resolve(data);
  });
}

/** The one failure the search doesn't retry: the project folder is gone. */
async function failForGood(url: string, query: string): Promise<void> {
  const key = await asked(url, query);
  const config = { headers: new AxiosHeaders() };
  await act(async () => {
    waiting.get(key)?.reject(
      new AxiosError("Conflict", "ERR_BAD_REQUEST", config, null, {
        data: { error: "Can't list files", code: "FILE_SEARCH_ROOT_UNREADABLE" },
        status: 409,
        statusText: "Conflict",
        headers: {},
        config,
      }),
    );
    waiting.delete(key);
    await Promise.resolve();
  });
}

function files(...paths: string[]) {
  return {
    files: paths.map((path) => ({
      path: path.replace(/\/$/, ""),
      is_dir: path.endsWith("/"),
      positions: [],
    })),
    skipped_entries: 0,
    invalid_ignore_rules: 0,
  };
}

function conversation(id: number, title: string) {
  return {
    feature_id: id,
    feature_title: title,
    project_id: 3,
    project_name: "Cadencr",
    feature_status: "active",
    last_message_at: "2026-11-01 10:00:00",
  };
}

const COMMANDS: SlashCommand[] = [
  { name: "compact", description: "Free up context", kind: "command" },
  { name: "review", description: "Review changes, lint, etc", kind: "skill" },
  { name: "cadencr:handoff", description: "Transfer this work", kind: "cadencr" },
];

const onEnterSend = vi.fn(() => true);
let editor: LexicalEditor;

function CaptureEditor(): null {
  [editor] = useLexicalComposerContext();
  return null;
}

const SYNTAX: PromptEditorSyntax = { isCommand: () => false, shellCommands: false };

function Composer({ loading }: { loading?: boolean }): ReactElement {
  return (
    <LexicalComposer
      initialConfig={{
        namespace: "test",
        nodes: [MentionNode, SlashCommandNode, ConversationReferenceNode],
        onError: (error) => {
          throw error;
        },
      }}
    >
      <PlainTextPlugin
        contentEditable={<ContentEditable aria-label="Prompt" aria-multiline />}
        ErrorBoundary={LexicalErrorBoundary}
      />
      <CaptureEditor />
      <MentionPlugin projectId={1} featureId={2} />
      <ConversationReferencePlugin currentFeatureId={2} />
      <SlashCommandPlugin
        commands={COMMANDS}
        isLoading={loading}
        commandKindsAtPromptStart={["command", "skill", "cadencr"]}
        commandKindsMidPrompt={["command", "skill"]}
        triggerChar="/"
      />
      <KeyboardShortcutsPlugin onEnterSend={onEnterSend} syntax={SYNTAX} />
    </LexicalComposer>
  );
}

function renderComposer(mcp: "on" | "off" = "on", loading = false): void {
  const value = mcp === "on" ? "true" : "false";
  renderWithQueries((queryClient) =>
    seedQuery(queryClient, getWorkspaceSettingsQueryKey(), [
      { key: WORKSPACE_MCP_ENABLED_SETTING_KEY, value },
      { key: PROJECT_MCP_ENABLED_SETTING_KEY, value },
    ]),
  )(<Composer loading={loading} />);
}

/** Types at the caret, as one input event. */
async function type(text: string): Promise<void> {
  await act(async () => {
    editor.update(() => {
      const selection = $getSelection() ?? $getRoot().selectEnd();
      if ($isRangeSelection(selection)) selection.insertText(text);
    });
  });
}

/** What one Backspace after an inserted reference does: jsdom has no `Selection.modify`. */
async function deleteTrailingSpace(): Promise<void> {
  await act(async () => {
    editor.update(() => {
      const space = $getRoot().getLastDescendant();
      if (space?.getTextContent() === " ") space.remove();
      $getRoot().selectEnd();
    });
  });
}

async function press(key: string, init: KeyboardEventInit = {}): Promise<void> {
  await act(async () => {
    fireEvent.keyDown(screen.getByRole("textbox"), { key, ...init });
  });
}

function prompt(): string {
  return editor.getEditorState().read(() => $getRoot().getTextContent());
}

function activeOption(): string | null {
  return document.querySelector('[role="option"][aria-selected="true"]')?.textContent ?? null;
}

beforeEach(() => {
  waiting.clear();
  onEnterSend.mockClear();
  localStorage.clear();
  vi.spyOn(client, "customInstance").mockImplementation(
    ({ url = "", params }: AxiosRequestConfig) => {
      if (url !== FILES && url !== CONVERSATIONS) return Promise.resolve([] as never);
      const { query = "" } = params as { query?: string };
      const request = Promise.withResolvers<unknown>();
      waiting.set(requestKey(url, query), request);
      return request.promise as Promise<never>;
    },
  );
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("@ files", () => {
  async function typeFootOverAnOlderList(): Promise<void> {
    renderComposer();
    await type("@fo");
    await answer(FILES, "fo", files("src/format.test.ts", "src/Footer.tsx"));
    await waitFor(() => expect(activeOption()).toContain("format.test.ts"));
    await type("ot");
  }

  it("waits for the query's own answer when Enter comes before it, then inserts its first row", async () => {
    await typeFootOverAnOlderList();
    await press("Enter");
    expect(prompt()).toBe("@foot");

    await answer(FILES, "foot", files("src/Footer.tsx", "src/football.ts"));
    await waitFor(() => expect(prompt()).toBe("@src/Footer.tsx "));
    expect(onEnterSend).not.toHaveBeenCalled();
  });

  it("asks at once when a key is waiting, instead of letting the debounce run", async () => {
    await typeFootOverAnOlderList();
    expect(waiting.has(requestKey(FILES, "foot"))).toBe(false);
    const before = performance.now();
    await press("Tab");
    await answer(FILES, "foot", files("src/Footer.tsx"));
    expect(performance.now() - before).toBeLessThan(140);
    await waitFor(() => expect(prompt()).toBe("@src/Footer.tsx "));
  });

  it("has no active row while the list answers an older query, and arrows don't make one", async () => {
    await typeFootOverAnOlderList();
    expect(screen.getAllByRole("option")).toHaveLength(2);
    expect(activeOption()).toBeNull();
    await press("ArrowDown");
    expect(activeOption()).toBeNull();
    expect(screen.getByRole("textbox")).not.toHaveAttribute("aria-activedescendant");
  });

  it.each([
    ["typing on", () => type("e"), "@foote"],
    ["Esc", () => press("Escape"), "@foot"],
    ["an arrow", () => press("ArrowDown"), "@foot"],
    [
      "moving the caret",
      () =>
        act(async () => {
          editor.update(() => {
            $getRoot().selectStart();
          });
        }),
      "@foot",
    ],
  ])("drops the wait on %s", async (_name, interrupt, expected) => {
    await typeFootOverAnOlderList();
    await press("Enter");
    const request = waiting.get(await asked(FILES, "foot"));
    await interrupt();
    await act(async () => {
      request?.resolve(files("src/Footer.tsx"));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(prompt()).toBe(expected);
    expect(onEnterSend).not.toHaveBeenCalled();
  });

  describe("Shift+Enter adds a line", () => {
    const breakLine = () => press("Enter", { shiftKey: true });

    it("while the search is pending, and nothing is inserted when it answers", async () => {
      await typeFootOverAnOlderList();
      await breakLine();
      expect(prompt()).toBe("@foot\n");
      await type("next");
      await answerIfAsked("foot", files("src/Footer.tsx"));
      expect(prompt()).toBe("@foot\nnext");
    });

    it("and lets go of an Enter that was waiting", async () => {
      await typeFootOverAnOlderList();
      await press("Enter");
      const request = waiting.get(await asked(FILES, "foot"));
      await breakLine();
      await act(async () => {
        request?.resolve(files("src/Footer.tsx"));
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(prompt()).toBe("@foot\n");
    });

    it("with a row active", async () => {
      renderComposer();
      await type("@foot");
      await answer(FILES, "foot", files("src/Footer.tsx"));
      await waitFor(() => expect(activeOption()).toContain("Footer.tsx"));
      await breakLine();
      expect(prompt()).toBe("@foot\n");
      expect(onEnterSend).not.toHaveBeenCalled();
    });
  });

  it("inserts and sends nothing when the awaited search fails, and says why", async () => {
    await typeFootOverAnOlderList();
    await press("Enter");
    await failForGood(FILES, "foot");
    expect(await screen.findByRole("alert")).toHaveTextContent("The project folder can't be read");
    expect(prompt()).toBe("@foot");
    expect(onEnterSend).not.toHaveBeenCalled();
  });

  it("says when the awaited search finds nothing; the next Enter sends", async () => {
    renderComposer();
    await type("@zzz");
    await press("Enter");
    await answer(FILES, "zzz", files());
    expect(await screen.findByText("No file matches “zzz”")).toBeInTheDocument();
    expect(onEnterSend).not.toHaveBeenCalled();

    await press("Enter");
    expect(onEnterSend).toHaveBeenCalledOnce();
    expect(prompt()).toBe("@zzz");
  });

  it("sends when the query names no file, though the fuzzy search found its letters", async () => {
    renderComposer();
    await type("thanks @nobody");
    await answer(FILES, "nobody", files("src/new-onboarding/body.ts"));
    expect(await screen.findByText("No close match for “nobody”")).toBeInTheDocument();
    expect(activeOption()).toBeNull();

    await press("Enter");
    expect(onEnterSend).toHaveBeenCalledOnce();
    expect(prompt()).toBe("thanks @nobody");
  });

  it("still inserts a guess on Tab, or once an arrow reached it", async () => {
    renderComposer();
    await type("@nobody");
    await answer(FILES, "nobody", files("src/new-onboarding/body.ts"));
    await screen.findByRole("option");
    await press("ArrowDown");
    expect(activeOption()).toContain("body.ts");
    await press("Enter");
    await waitFor(() => expect(prompt()).toBe("@src/new-onboarding/body.ts "));
    expect(onEnterSend).not.toHaveBeenCalled();
  });

  it("stays closed on an inserted reference, so Enter sends after a Backspace", async () => {
    renderComposer();
    await type("@foot");
    await answer(FILES, "foot", files("src/Footer.tsx"));
    await waitFor(() => expect(activeOption()).toContain("Footer.tsx"));
    await press("Enter");
    await waitFor(() => expect(prompt()).toBe("@src/Footer.tsx "));

    await deleteTrailingSpace();
    expect(prompt()).toBe("@src/Footer.tsx");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    await press("Enter");
    expect(onEnterSend).toHaveBeenCalledOnce();
    expect(prompt()).toBe("@src/Footer.tsx");
  });

  it("stays closed after Esc while the same mention goes on", async () => {
    renderComposer();
    await type("@foot");
    await answer(FILES, "foot", files("src/Footer.tsx"));
    await screen.findByRole("listbox");
    await press("Escape");
    await type("er");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    await press("Enter");
    expect(onEnterSend).toHaveBeenCalledOnce();
  });

  it("points the editor at the list only while its list and active row are on screen", async () => {
    renderComposer();
    const textbox = screen.getByRole("textbox");
    await type("@foot");
    expect(textbox).not.toHaveAttribute("aria-controls");
    await answer(FILES, "foot", files("src/Footer.tsx"));

    await waitFor(() => expect(textbox).toHaveAttribute("aria-activedescendant"));
    for (const attribute of ["aria-controls", "aria-activedescendant"]) {
      expect(document.getElementById(textbox.getAttribute(attribute) ?? "")).not.toBeNull();
    }
    expect(textbox).toHaveAttribute("aria-haspopup", "listbox");
    // Not supported on a `textbox`, and `combobox` is single-line.
    expect(textbox).not.toHaveAttribute("aria-expanded");

    await press("Escape");
    for (const attribute of ["aria-controls", "aria-activedescendant", "aria-haspopup"]) {
      expect(textbox).not.toHaveAttribute(attribute);
    }
  });
});

describe("@@ conversations", () => {
  it("keeps going over spaces, and inserts the conversation its words name", async () => {
    renderComposer();
    await type("see @@Fix flaky");
    await answer(CONVERSATIONS, "Fix flaky", [conversation(42, "Fix flaky tests")]);
    await waitFor(() => expect(activeOption()).toContain("Fix flaky tests"));
    await press("Enter");
    await waitFor(() =>
      expect(prompt()).toBe("see [@@Cadencr / Fix flaky tests](cadencr-conversation:feature/42) "),
    );
  });

  it("waits for the query's own answer, like @", async () => {
    renderComposer();
    await type("@@au");
    await answer(CONVERSATIONS, "au", [conversation(1, "Audit log")]);
    await waitFor(() => expect(activeOption()).toContain("Audit log"));
    await type("th");
    await press("Enter");
    await answer(CONVERSATIONS, "auth", [conversation(2, "Auth work")]);
    await waitFor(() => expect(prompt()).toContain("feature/2)"));
    expect(onEnterSend).not.toHaveBeenCalled();
  });

  it("closes once its words name nothing, and asks no more about that sentence", async () => {
    renderComposer();
    await type("@@auth then");
    await answer(CONVERSATIONS, "auth then", []);
    await waitFor(() => expect(screen.queryByText(/loading/i)).not.toBeInTheDocument());
    expect(document.querySelector("[data-composer-popover]")).toBeNull();

    await type(" ship it");
    await press("Enter");
    expect(onEnterSend).toHaveBeenCalledOnce();
    expect([...waiting.keys()].filter((key) => key.includes("ship"))).toEqual([]);
  });

  it("says when a single word names nothing, then lets Enter send", async () => {
    renderComposer();
    await type("@@zzz");
    await answer(CONVERSATIONS, "zzz", []);
    expect(await screen.findByText("No conversation matches “zzz”")).toBeInTheDocument();
    await press("Enter");
    expect(onEnterSend).toHaveBeenCalledOnce();
  });

  it("never opens the file picker as well", async () => {
    renderComposer();
    await type("@@");
    await answer(CONVERSATIONS, "", [conversation(1, "Audit log")]);
    await type("Fix @foot");
    await answer(FILES, "foot", files("src/Footer.tsx"));
    expect(await screen.findAllByRole("listbox")).toHaveLength(1);
  });
});

describe("/ commands", () => {
  it("inserts the row of the query on screen, pressed in the same tick", async () => {
    renderComposer();
    await act(async () => {
      editor.update(
        () => {
          const paragraph = $createParagraphNode().append($createTextNode("/rev"));
          $getRoot().clear().append(paragraph);
          paragraph.selectEnd();
        },
        { discrete: true },
      );
    });
    await act(async () => {
      editor.update(
        () => {
          $getRoot()
            .clear()
            .append($createParagraphNode().append($createTextNode("/comp")));
          $getRoot().selectEnd();
        },
        { discrete: true },
      );
      fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    });
    await waitFor(() => expect(prompt()).toBe("/compact "));
    expect(onEnterSend).not.toHaveBeenCalled();
  });

  it("holds Enter on a Cadencr skill that needs the MCP servers, and shows the reason", async () => {
    renderComposer("off");
    await type("/handoff");
    const option = await screen.findByRole("option");
    expect(option).toHaveAttribute("aria-disabled", "true");
    expect(option).toHaveTextContent("Enable the project and workspace MCP");
    await press("Enter");
    await press("Tab");
    expect(onEnterSend).not.toHaveBeenCalled();
    expect(prompt()).toBe("/handoff");
  });

  it("holds Enter while the commands load", async () => {
    renderComposer("on", true);
    await type("/rev");
    expect(screen.getByText("Loading commands…")).toBeInTheDocument();
    await press("Enter");
    expect(onEnterSend).not.toHaveBeenCalled();
    expect(prompt()).toBe("/rev");
  });

  it("says when nothing matches, then lets Enter send", async () => {
    renderComposer();
    await type("/zzz");
    expect(screen.getByText("No command matches “/zzz”")).toBeInTheDocument();
    await press("Enter");
    expect(onEnterSend).toHaveBeenCalledOnce();
  });

  it("leaves a path alone, and sends a mid-prompt word found only in a description", async () => {
    renderComposer();
    await type("look at /etc");
    expect(screen.getByRole("option")).toHaveTextContent("review");
    expect(activeOption()).toBeNull();
    await type("/hosts");
    expect(document.querySelector("[data-composer-popover]")).toBeNull();
    await press("Enter");
    expect(onEnterSend).toHaveBeenCalledOnce();
  });

  it("leads the next opening with the commands really inserted", async () => {
    renderComposer();
    await type("/comp");
    await press("Enter");
    await waitFor(() => expect(prompt()).toBe("/compact "));
    await act(async () => {
      editor.update(() => {
        $getRoot().clear().append($createParagraphNode());
        $getRoot().selectEnd();
      });
    });
    await type("/");
    const recent = screen.getByRole("group", { name: "Recent" });
    expect(recent).toHaveTextContent("compact");
    expect(screen.queryByRole("group", { name: "Commands" })).not.toBeInTheDocument();
  });
});
