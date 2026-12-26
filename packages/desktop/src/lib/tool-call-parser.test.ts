import { describe, it, expect } from "vitest";
import { uiI18n } from "@/lib/i18n/ui";
import {
  getToolActivityLabel,
  isCadencrPlanPresentationTool,
  parseToolCall,
} from "./tool-call-parser";
import { parseMcpTool } from "./mcp-tool-parser";

describe("parseToolCall", () => {
  it("returns undefined for unknown tool", () => {
    expect(parseToolCall("UnknownTool")).toBeUndefined();
  });

  it("parses Read tool with file_path", () => {
    const result = parseToolCall("Read", JSON.stringify({ file_path: "src/main.ts" }));
    expect(result).toEqual({ label: "Reading file", detail: "src/main.ts" });
  });

  it("parses ACP Read metadata with a location path", () => {
    const result = parseToolCall(
      "Read",
      JSON.stringify({
        description: "Read the Codex adapter",
        path: "/repo/packages/service/src/domain/agents/codex/adapter.rs",
        locations: [{ path: "/repo/packages/service/src/domain/agents/codex/adapter.rs" }],
      }),
    );
    expect(result).toEqual({
      label: "Reading file",
      detail: "/repo/packages/service/src/domain/agents/codex/adapter.rs",
    });
  });

  it("parses LS tool with path", () => {
    const result = parseToolCall("LS", JSON.stringify({ path: "src" }));
    expect(result).toEqual({ label: "Listing files", detail: "src" });
  });

  it("parses Write tool with file_path", () => {
    const result = parseToolCall("Write", JSON.stringify({ file_path: "src/out.ts" }));
    expect(result).toEqual({ label: "Writing file", detail: "src/out.ts" });
  });

  it("parses Edit tool with file_path", () => {
    const result = parseToolCall("Edit", JSON.stringify({ file_path: "src/edit.ts" }));
    expect(result).toEqual({ label: "Editing file", detail: "src/edit.ts" });
  });

  it("parses apply_patch tool with patchText", () => {
    const result = parseToolCall(
      "apply_patch",
      JSON.stringify({
        patchText: "*** Begin Patch\n*** Add File: toto.txt\n+hello\n*** End Patch\n",
      }),
    );
    expect(result).toEqual({ label: "Applying patch", detail: "toto.txt" });
  });

  it("parses Bash tool with command", () => {
    const result = parseToolCall("Bash", JSON.stringify({ command: "git status" }));
    expect(result).toEqual({ label: "Running command", detail: "git status" });
  });

  it("parses Codex exec_command with cmd", () => {
    const result = parseToolCall("exec_command", JSON.stringify({ cmd: "pnpm test" }));
    expect(result).toEqual({ label: "Starting terminal command", detail: "pnpm test" });
  });

  it("parses Codex write_stdin polling", () => {
    const result = parseToolCall("write_stdin", JSON.stringify({ session_id: 42, chars: "" }));
    expect(result).toEqual({
      label: "Writing to terminal",
      detail: "poll session 42",
    });
  });

  it("parses Codex write_stdin interrupt", () => {
    const result = parseToolCall(
      "write_stdin",
      JSON.stringify({ session_id: 42, chars: "\u0003" }),
    );
    expect(result).toEqual({
      label: "Writing to terminal",
      detail: "interrupt session 42",
    });
  });

  it("parses Codex write_stdin typed input without exposing content", () => {
    const result = parseToolCall("write_stdin", JSON.stringify({ session_id: 42, chars: "yes\n" }));
    expect(result).toEqual({
      label: "Writing to terminal",
      detail: "send 4 chars to session 42",
    });
  });

  it("parses Task tool with description", () => {
    const result = parseToolCall("Task", JSON.stringify({ description: "Find agent files" }));
    expect(result).toEqual({ label: "Running subtask", detail: "Find agent files" });
  });

  it("parses Agent tool with description (same as Task)", () => {
    const result = parseToolCall("Agent", JSON.stringify({ description: "Find agent files" }));
    expect(result).toEqual({ label: "Running subtask", detail: "Find agent files" });
  });

  it("parses Glob tool with pattern only", () => {
    const result = parseToolCall("Glob", JSON.stringify({ pattern: "**/*.ts" }));
    expect(result).toEqual({ label: "Finding files", detail: "**/*.ts" });
  });

  it("parses Glob tool with pattern and path", () => {
    const result = parseToolCall("Glob", JSON.stringify({ pattern: "*.ts", path: "src/" }));
    expect(result).toEqual({ label: "Finding files", detail: "*.ts in src/" });
  });

  it("parses Grep tool with pattern", () => {
    const result = parseToolCall("Grep", JSON.stringify({ pattern: "useState" }));
    expect(result).toEqual({ label: "Searching code", detail: "useState" });
  });

  it("parses Grep tool with pattern, type, and path", () => {
    const result = parseToolCall(
      "Grep",
      JSON.stringify({ pattern: "foo", type: "ts", path: "src/" }),
    );
    expect(result).toEqual({ label: "Searching code", detail: "foo (ts) in src/" });
  });

  it("parses canonical ACP Search with its pattern and path", () => {
    const result = parseToolCall(
      "Search",
      JSON.stringify({ pattern: "normalize_tool_input", path: "packages/service/src" }),
    );
    expect(result).toEqual({
      label: "Searching code",
      detail: "normalize_tool_input in packages/service/src",
    });
  });

  it("falls back to the ACP title-derived description for Search", () => {
    const result = parseToolCall(
      "Search",
      JSON.stringify({ description: "Find adapter tests", path: "packages/service" }),
    );
    expect(result).toEqual({
      label: "Searching code",
      detail: "Find adapter tests in packages/service",
    });
  });

  it.each([
    ["Delete", { path: "src/old.ts" }, { label: "Deleting file", detail: "src/old.ts" }],
    [
      "Move",
      { source: "src/old.ts", destination: "src/new.ts" },
      { label: "Moving file", detail: "src/old.ts → src/new.ts" },
    ],
    [
      "Think",
      { description: "Check edge cases" },
      { label: "Thinking", detail: "Check edge cases" },
    ],
    [
      "Fetch",
      { url: "https://example.com/spec" },
      { label: "Fetching resource", detail: "https://example.com/spec" },
    ],
    ["SwitchMode", { targetModeId: "plan" }, { label: "Switching mode", detail: "plan" }],
    [
      "GenerateImage",
      { description: "Architecture diagram", filePath: "/tmp/diagram.png" },
      { label: "Generating image", detail: "/tmp/diagram.png" },
    ],
  ])("parses canonical ACP %s tools", (toolName, args, expected) => {
    expect(parseToolCall(toolName, JSON.stringify(args))).toEqual(expected);
  });

  it("uses standard ACP descriptions for otherwise unknown tools", () => {
    expect(
      parseToolCall("CustomCursorTool", JSON.stringify({ description: "Inspect workspace" })),
    ).toEqual({ label: "Running CustomCursorTool", detail: "Inspect workspace" });
  });

  it("parses WebSearch tool", () => {
    const result = parseToolCall("WebSearch", JSON.stringify({ query: "react hooks" }));
    expect(result).toEqual({ label: "Searching web", detail: "react hooks" });
  });

  it("parses WebFetch tool", () => {
    const result = parseToolCall("WebFetch", JSON.stringify({ url: "https://example.com" }));
    expect(result).toEqual({ label: "Fetching page", detail: "https://example.com" });
  });

  it("parses ExitPlanMode with no detail", () => {
    const result = parseToolCall("ExitPlanMode");
    expect(result).toEqual({ label: "Plan ready for review" });
  });

  it("handles malformed JSON args gracefully", () => {
    const result = parseToolCall("Read", "{invalid json");
    expect(result).toBeDefined();
    expect(result!.label).toBe("Reading file");
    expect(result!.detail).toBeUndefined();
  });

  it("handles missing args gracefully", () => {
    const result = parseToolCall("Read");
    expect(result).toEqual({ label: "Reading file", detail: undefined });
  });

  it("handles null args gracefully", () => {
    const result = parseToolCall("Edit", "null");
    expect(result).toEqual({ label: "Editing file", detail: undefined });
  });

  it("handles args with wrong types gracefully", () => {
    const result = parseToolCall("Read", JSON.stringify({ file_path: 123 }));
    expect(result).toEqual({ label: "Reading file", detail: undefined });
  });
});

describe("getToolActivityLabel", () => {
  it("translates host labels while keeping command text and URLs intact", () => {
    uiI18n.addResource("fr", "ui", "tools.activity.runningCommand", "Exécution de la commande");
    uiI18n.addResource("fr", "ui", "tools.mcp.openingUrl", "Ouverture de l’URL");
    const t = uiI18n.getFixedT("fr", "ui");
    try {
      expect(getToolActivityLabel("Bash", '{"command":"git status"}', t)).toBe(
        "Exécution de la commande: git status",
      );
      expect(
        getToolActivityLabel(
          "mcp__cadencr-browser__browser_open_url",
          '{"url":"https://example.com/path?q=original"}',
          t,
        ),
      ).toBe("[browser] Ouverture de l’URL: https://example.com/path?q=original");
    } finally {
      uiI18n.removeResourceBundle("fr", "ui");
    }
  });

  it("returns label with detail when detail is present", () => {
    expect(getToolActivityLabel("Read", JSON.stringify({ file_path: "foo.ts" }))).toBe(
      "Reading file: foo.ts",
    );
  });

  it("returns patch activity label for apply_patch", () => {
    expect(
      getToolActivityLabel(
        "apply_patch",
        JSON.stringify({
          patchText: "*** Begin Patch\n*** Add File: toto.txt\n+hello\n*** End Patch\n",
        }),
      ),
    ).toBe("Applying patch: toto.txt");
  });

  it("returns label only when no detail", () => {
    expect(getToolActivityLabel("ExitPlanMode")).toBe("Plan ready for review");
  });

  it("returns Codex write_stdin activity label", () => {
    expect(
      getToolActivityLabel("write_stdin", JSON.stringify({ session_id: "abc", chars: "\u0004" })),
    ).toBe("Writing to terminal: send EOF to session abc");
  });

  it("returns 'Running <toolName>' for unknown tools", () => {
    expect(getToolActivityLabel("UnknownTool")).toBe("Running UnknownTool");
  });

  it("returns prefixed label for Cadencr MCP tools", () => {
    expect(
      getToolActivityLabel(
        "mcp__cadencr-browser__browser_open_url",
        JSON.stringify({ url: "http://localhost:5173" }),
      ),
    ).toBe("[browser] Opening URL: http://localhost:5173");
  });

  it("uses a generic label for unknown MCP tools", () => {
    expect(getToolActivityLabel("mcp__unknown__read")).toBe("[unknown] Read");
  });
});

describe("parseMcpTool", () => {
  it("names the server the CLI registers, never an app behind a shared one", () => {
    expect(parseMcpTool("mcp__linear__list_issues")?.registeredServer).toBe("linear");
    expect(parseMcpTool("mcp__cadencr-browser__browser_click")?.registeredServer).toBeUndefined();
    expect(
      parseMcpTool("mcp__codex_apps__github___search_commits")?.registeredServer,
    ).toBeUndefined();
  });

  it("returns undefined for non-MCP tools", () => {
    expect(parseMcpTool("Read")).toBeUndefined();
  });

  it("does not infer MCP identity from ordinary tool arguments", () => {
    expect(
      parseMcpTool(
        "Deploy",
        JSON.stringify({ server: "production", tool: "release", arguments: { version: "1" } }),
      ),
    ).toBeUndefined();
  });

  it("parses server and tool from cadencr MCP tool name", () => {
    const result = parseMcpTool("mcp__cadencr-browser__browser_open_url");
    expect(result).toBeDefined();
    expect(result!.server).toBe("browser");
    expect(result!.tool).toBe("browser_open_url");
  });

  it("parses Cadencr MCP tool names", () => {
    const result = parseMcpTool("mcp__cadencr-browser__browser_list_tabs");
    expect(result).toBeDefined();
    expect(result!.server).toBe("browser");
    expect(result!.tool).toBe("browser_list_tabs");
    expect(result!.label).toBe("Listing browser tabs");
  });

  it("parses Codex namespace MCP tool names as Cadencr tools", () => {
    const result = parseMcpTool("mcp__cadencr_browser____browser_screenshot");
    expect(result).toBeDefined();
    expect(result!.server).toBe("browser");
    expect(result!.tool).toBe("browser_screenshot");
    expect(result!.label).toBe("Taking screenshot");
  });

  it("unwraps current structured MCP arguments", () => {
    const result = parseMcpTool(
      "mcp__chrome-devtools__take_screenshot",
      JSON.stringify({
        server: "chrome-devtools",
        tool: "take_screenshot",
        status: "inProgress",
        arguments: { filePath: "/tmp/capture.png", fullPage: true },
      }),
    );

    expect(result).toMatchObject({
      server: "chrome-devtools",
      tool: "take_screenshot",
      label: "Taking screenshot",
      detail: "/tmp/capture.png",
      arguments: { filePath: "/tmp/capture.png", fullPage: true },
    });
  });

  it("parses historical bare MCP names", () => {
    expect(
      parseMcpTool(
        "chrome-devtools_take_screenshot",
        JSON.stringify({ filePath: "/tmp/open-code.png" }),
      ),
    ).toMatchObject({
      server: "chrome-devtools",
      tool: "take_screenshot",
      detail: "/tmp/open-code.png",
    });
    expect(parseMcpTool("codegraph_codegraph_context", "null")).toMatchObject({
      server: "codegraph",
      tool: "codegraph_context",
      arguments: {},
    });
  });

  it("normalizes current and historical app connector names", () => {
    const current = parseMcpTool(
      "mcp__codex_apps__github.search_commits",
      JSON.stringify({
        server: "codex_apps",
        tool: "github.search_commits",
        arguments: { repository_full_name: "org/repo" },
      }),
    );
    const historical = parseMcpTool("mcp__codex_apps__github___search_commits");

    expect(current).toMatchObject({
      server: "github",
      tool: "search_commits",
      label: "Searching commits",
      detail: "org/repo",
    });
    expect(historical).toMatchObject({
      server: "github",
      tool: "search_commits",
      label: "Searching commits",
    });
  });

  it("parses project and workspace MCP tool names as Cadencr tools", () => {
    const project = parseMcpTool(
      "mcp__cadencr-project__project_spawn_session",
      JSON.stringify({ title: "Investigate flaky login test" }),
    );
    expect(project).toMatchObject({
      server: "project",
      tool: "project_spawn_session",
      label: "Spawning session",
      detail: "Investigate flaky login test",
    });

    const workspace = parseMcpTool(
      "mcp__cadencr_workspace____workspace_read_sessions",
      JSON.stringify({ query: "MCP session spawning" }),
    );
    expect(workspace).toMatchObject({
      server: "workspace",
      tool: "workspace_read_sessions",
      label: "Searching workspace sessions",
      detail: "MCP session spawning",
    });
  });

  it("returns known human-readable label", () => {
    expect(parseMcpTool("mcp__cadencr-browser__browser_open_url")!.label).toBe("Opening URL");
    expect(parseMcpTool("mcp__cadencr-browser__browser_screenshot")!.label).toBe(
      "Taking screenshot",
    );
  });

  it("does not identify MCP tools as plan presentation tools", () => {
    expect(isCadencrPlanPresentationTool("mcp__cadencr-browser__browser_open_url")).toBe(false);
    expect(isCadencrPlanPresentationTool("mcp__chrome_devtools____click")).toBe(false);
  });

  it("title-cases unknown tool names as fallback", () => {
    expect(parseMcpTool("mcp__cadencr-browser__do_something_new")!.label).toBe("Do Something New");
  });

  it("extracts title from args as detail", () => {
    const result = parseMcpTool(
      "mcp__cadencr-browser__browser_open_url",
      JSON.stringify({ title: "Setup DB" }),
    );
    expect(result!.detail).toBe("Setup DB");
  });

  it("extracts tab_id as detail for browser_screenshot", () => {
    const result = parseMcpTool(
      "mcp__cadencr-browser__browser_screenshot",
      JSON.stringify({ tab_id: "tab-42" }),
    );
    expect(result!.detail).toBe("Tab tab-42");
  });

  it("handles missing args gracefully", () => {
    const result = parseMcpTool("mcp__cadencr-browser__browser_list_tabs");
    expect(result).toBeDefined();
    expect(result!.detail).toBeUndefined();
  });

  it("handles malformed JSON args", () => {
    const result = parseMcpTool("mcp__cadencr-browser__browser_open_url", "{bad json");
    expect(result).toBeDefined();
    expect(result!.label).toBe("Opening URL");
    expect(result!.detail).toBeUndefined();
  });

  it("handles null args", () => {
    const result = parseMcpTool("mcp__cadencr-browser__browser_open_url", "null");
    expect(result).toBeDefined();
    expect(result!.label).toBe("Opening URL");
    expect(result!.detail).toBeUndefined();
  });

  it("falls back past empty-string title to summary", () => {
    const result = parseMcpTool(
      "mcp__cadencr-browser__browser_open_url",
      JSON.stringify({ title: "", summary: "Explored the theme" }),
    );
    expect(result!.detail).toBe("Explored the theme");
  });

  it("falls back past empty title/summary to commit_message", () => {
    const result = parseMcpTool(
      "mcp__cadencr-browser__browser_open_url",
      JSON.stringify({ title: "", summary: "", commit_message: "feat: add one-dark theme" }),
    );
    expect(result!.detail).toBe("feat: add one-dark theme");
  });

  it("falls back to truncated prompt when title/summary/commit_message are empty", () => {
    const longPrompt = "a".repeat(120);
    const result = parseMcpTool(
      "mcp__cadencr-browser__browser_open_url",
      JSON.stringify({ title: "", prompt: longPrompt }),
    );
    expect(result!.detail).toHaveLength(80);
  });

  it("falls back to unwrapping non-truncated call_mcp_tool payloads", () => {
    const result = parseMcpTool(
      "call_mcp_tool",
      JSON.stringify({
        Arguments: { title: "Usage CadencR", html: "<div>chart</div>" },
        ServerName: "cadencr-project",
        ToolName: "project_visual_create",
        description: "MCP Tool project_visual_create",
      }),
    );
    expect(result).toEqual({
      server: "project",
      tool: "project_visual_create",
      label: "Creating visual",
      detail: "Usage CadencR",
      arguments: { title: "Usage CadencR", html: "<div>chart</div>" },
    });

    const emptyArgs = parseMcpTool(
      "call_mcp_tool",
      JSON.stringify({
        Arguments: null,
        ServerName: "cadencr-workspace",
        ToolName: "workspace_list_projects",
      }),
    );
    expect(emptyArgs).toEqual({
      server: "workspace",
      tool: "workspace_list_projects",
      label: "Listing workspace projects",
      detail: undefined,
      arguments: {},
    });

    expect(
      parseMcpTool(
        "Deploy",
        JSON.stringify({
          ServerName: "cadencr-project",
          ToolName: "project_visual_create",
          Arguments: {},
        }),
      ),
    ).toBeUndefined();
    expect(
      parseMcpTool(
        "call_mcp_tool",
        JSON.stringify({ ServerName: "bad__server", ToolName: "foo", Arguments: {} }),
      ),
    ).toBeUndefined();
  });

  it("drops null nested arguments without leaking outer structured MCP fields", () => {
    const result = parseMcpTool(
      "mcp__cadencr-workspace__workspace_list_projects",
      JSON.stringify({
        server: "cadencr-workspace",
        tool: "workspace_list_projects",
        arguments: null,
        description: "MCP Tool workspace_list_projects",
      }),
    );
    expect(result).toEqual({
      server: "workspace",
      tool: "workspace_list_projects",
      label: "Listing workspace projects",
      detail: undefined,
      arguments: {},
    });
  });
});
