import { describe, expect, it } from "vitest";
import type { AgentBlockData } from "@/types/agent-block";
import {
  displayItemBlocks,
  buildDisplayItems,
  countRenderableDisplayRows,
  deriveAgentStreamDisplayBlocks,
  filterRenderableBlocks,
  flowStreamingBlockId,
  liveDisplayItemKey,
  replyOpenerBlockId,
} from "@/lib/agent-stream-display";

function block(id: string, content: string, extra: Partial<AgentBlockData> = {}): AgentBlockData {
  return { id, type: "text", content, ...extra };
}

describe("agentStreamDisplay", () => {
  it("filters rows the renderer returns null for", () => {
    const visibleText = block("text", "visible");
    const emptyThinking = block("empty-thinking", "", { type: "thinking" });
    const hiddenToolResult = block("hidden-result", "read output", {
      type: "tool_result",
      sourceToolName: "Read",
    });

    expect(filterRenderableBlocks([visibleText, emptyThinking, hiddenToolResult])).toEqual([
      visibleText,
    ]);
  });

  it("drops todo updates, which draw nothing, so they take no row", () => {
    const todo = block("todo", "{}", { type: "tool_call", toolName: "TodoWrite" });
    const bash = block("bash", "ls", { type: "tool_call", toolName: "Bash" });
    expect(filterRenderableBlocks([todo, bash])).toEqual([bash]);
  });

  it("folds a restart marker into the resume that follows it", () => {
    const marker = block("marker", "restart", { type: "turn_interrupted" });
    const resume = block("resume", "Cadencr restarted while you were working", {
      type: "user_message",
      origin: {
        originKind: "system_generated",
        note: "restart_continuation",
      } as AgentBlockData["origin"],
    });
    const stopped = block("stopped", "", { type: "turn_interrupted" });
    const prompt = block("prompt", "go on", { type: "user_message" });

    expect(filterRenderableBlocks([marker, resume])).toEqual([resume]);
    expect(filterRenderableBlocks([marker, prompt])).toEqual([marker, prompt]);
    expect(filterRenderableBlocks([stopped, resume])).toEqual([stopped, resume]);
    expect(countRenderableDisplayRows([marker, resume])).toBe(1);
  });

  it("hides a widget's answer, which shows as the locked widget instead", () => {
    const widget = block("widget", "```cadencr-ui\n{}\n```");
    const answer = block("answer", '<cadencr-ui-submit widget="w">\n{}\n</cadencr-ui-submit>', {
      type: "user_message",
      origin: { originKind: "system_generated", note: "ui_submission" },
    });
    // The same text typed by the person stays a message.
    const typed = block("typed", answer.content, { type: "user_message" });

    expect(filterRenderableBlocks([widget, answer, typed])).toEqual([widget, typed]);
    expect(countRenderableDisplayRows([widget, answer])).toBe(1);
  });

  it("keeps the stopped-background-work marker above the resume", () => {
    const marker = block("marker", "restart_background", { type: "turn_interrupted" });
    const resume = block("resume", "Cadencr restarted after your previous turn ended", {
      type: "user_message",
      origin: {
        originKind: "system_generated",
        note: "restart_continuation",
      } as AgentBlockData["origin"],
    });

    // The resume divider says the agent resumed, not what was lost.
    expect(filterRenderableBlocks([marker, resume])).toEqual([marker, resume]);
  });

  it("keeps only Agent and Task tool results that render standalone", () => {
    const bashResult = block("bash", "bash output", {
      type: "tool_result",
      sourceToolName: "Bash",
    });
    const taskResult = block("task", "task output", {
      type: "tool_result",
      sourceToolName: "Task",
    });
    const editResult = block("edit", "changed file", {
      type: "tool_result",
      sourceToolName: "Edit",
    });

    expect(filterRenderableBlocks([bashResult, taskResult, editResult])).toEqual([taskResult]);
  });

  it("excludes child rows from the root agent stream display", () => {
    const root = block("root", "root");
    const child = block("child", "child", { parentToolUseId: "task-1" });

    expect(deriveAgentStreamDisplayBlocks([root, child])).toEqual([root]);
  });

  it("does not merge a prepended text block into the previously first visible row", () => {
    const createdAt = "2026-04-12T12:09:36Z";
    const previousFirst = block("current-first", "current", {
      createdAt,
      model: "openai/gpt-5.3-codex",
    });
    const prepended = block("older", "older", {
      createdAt,
      model: "openai/gpt-5.3-codex",
    });

    const displayBlocks = deriveAgentStreamDisplayBlocks([prepended, previousFirst]);

    expect(displayBlocks.map((item) => item.id)).toEqual(["older", "current-first"]);
    expect(displayBlocks[1]).toBe(previousFirst);
  });

  it("counts prepended rows after filtering hidden rows and child rows", () => {
    const current = [block("current", "current")];
    const next = [
      block("hidden", "hidden", { type: "tool_result", sourceToolName: "Read" }),
      block("child", "child", { parentToolUseId: "task-1" }),
      block("older-1", "older 1"),
      block("older-2", "older 2", { type: "thinking", content: "thinking" }),
      ...current,
    ];

    expect(countRenderableDisplayRows(next.slice(0, -current.length))).toBe(2);
  });

  it("returns zero renderable rows for batches that only contain hidden rows", () => {
    expect(
      countRenderableDisplayRows([
        block("hidden", "hidden", { type: "tool_result", sourceToolName: "Read" }),
        block("child", "child", { parentToolUseId: "task-1" }),
      ]),
    ).toBe(0);
  });

  it("filters internal runtime calls but preserves shared ToolSearch calls", () => {
    const internal = block("internal", "", { type: "tool_call", toolName: "update_plan" });
    const shared = block("shared", "", { type: "tool_call", toolName: "ToolSearch" });

    expect(filterRenderableBlocks([internal, shared])).toEqual([shared]);
  });

  it("keeps internal runtime errors as standalone compact rows", () => {
    const error = block("internal-error", "Runtime coordination failed", {
      type: "tool_result",
      sourceToolName: "update_plan",
      isError: true,
    });

    expect(filterRenderableBlocks([error])).toEqual([error]);
    expect(buildDisplayItems([error], { compact: true })).toEqual([
      expect.objectContaining({ kind: "block", key: "internal-error", block: error }),
    ]);
  });

  it("counts summary-mode rows as the collapsed row count (recap + final text)", () => {
    const turn = [
      block("u1", "prompt", { type: "user_message" }),
      block("t1", "read", { type: "tool_call", toolName: "Read" }),
      block("t2", "read", { type: "tool_call", toolName: "Read" }),
      block("t3", "bash", { type: "tool_call", toolName: "Bash" }),
      block("m0", "preamble"),
      block("m1", "final answer"),
    ];
    // Raw: user + 3 tools + 2 text = 6 rows. Summary: user + recap + final = 3.
    expect(countRenderableDisplayRows(turn)).toBe(6);
    expect(countRenderableDisplayRows(turn, { summaryMode: true })).toBe(3);
  });

  describe("buildDisplayItems (compact mode grouping)", () => {
    it("wraps every block in its own item when compact is off", () => {
      const text = block("t1", "hello");
      const bash = block("b1", "ls", { type: "tool_call", toolName: "Bash" });
      const items = buildDisplayItems([text, bash], { compact: false });
      expect(items.map((item) => item.kind)).toEqual(["block", "block"]);
      expect(items.map((item) => item.key)).toEqual(["t1", "b1"]);
    });

    it("groups consecutive non-text blocks into a flow row when compact is on", () => {
      const text = block("t1", "hello");
      const bash = block("b1", "ls", { type: "tool_call", toolName: "Bash" });
      const edit = block("e1", "edit", { type: "tool_call", toolName: "Edit" });
      const thinking = block("th1", "thinking…", { type: "thinking" });
      const user = block("u1", "user said", { type: "user_message" });
      const followup = block("th2", "thinking again", { type: "thinking" });

      const items = buildDisplayItems([text, bash, edit, thinking, user, followup], {
        compact: true,
      });

      expect(items.map((item) => item.kind)).toEqual([
        "block", // text
        "flow", // [bash, edit, thinking]
        "block", // user
        "flow", // [followup]
      ]);
      const flow = items[1];
      if (flow.kind !== "flow") throw new Error("expected flow row");
      expect(flow.blocks.map((b) => b.id)).toEqual(["b1", "e1", "th1"]);
    });

    describe("rhythm", () => {
      const thinking = block("th", "pondering", { type: "thinking" });
      const bash = block("b", "ls", { type: "tool_call", toolName: "Bash" });
      const blocks = [
        block("u", "go", { type: "user_message" }),
        thinking,
        bash,
        block("t", "answer"),
        block("s", "{}", { type: "turn_summary" }),
        block("u2", "again", { type: "user_message" }),
        block("b2", "pwd", { type: "tool_call", toolName: "Bash" }),
        block("s2", "{}", { type: "turn_summary" }),
      ];
      const spaceBelow = (rows: AgentBlockData[], compact: boolean) =>
        Object.fromEntries(
          buildDisplayItems(rows, { compact }).map((item) => [item.key, item.spaceBelow]),
        );

      it("hangs one gap under every row, consecutive steps closer, the last row none", () => {
        expect(spaceBelow(blocks, false)).toEqual({
          u: 20,
          th: 4,
          b: 18,
          t: 21,
          s: 22,
          u2: 20,
          b2: 20,
          s2: 0,
        });
        expect(spaceBelow(blocks, true)).toEqual({
          u: 20,
          "flow:th": 18,
          t: 21,
          s: 22,
          u2: 20,
          "flow:b2": 20,
          s2: 0,
        });
      });

      it("keeps the rows on screen as they are when an older page loads above them", () => {
        for (const compact of [false, true]) {
          const recent = spaceBelow(blocks.slice(3), compact);
          const merged = spaceBelow(blocks, compact);
          for (const [key, value] of Object.entries(recent)) expect(merged[key]).toBe(value);
        }
      });
    });

    it("deduplicates item keys when block ids repeat", () => {
      const a = block("dup", "first");
      const b = block("dup", "second");
      const items = buildDisplayItems([a, b], { compact: false });
      expect(items.map((item) => item.key)).toEqual(["dup", "dup#1"]);
    });

    it("folds a whole tool run into one row, however long", () => {
      const tools = Array.from({ length: 1_000 }, (_, index) =>
        block(`tool-${index}`, "", { type: "tool_call", toolName: "Read" }),
      );

      const items = buildDisplayItems(tools, { compact: true });

      expect(items).toHaveLength(1);
      expect(items[0].key).toBe("flow:tool-0");
      expect(countRenderableDisplayRows(tools, { compactMode: true })).toBe(1);
    });

    it("keeps the run's key when the tail grows", () => {
      const tools = Array.from({ length: 3 }, (_, index) =>
        block(`tool-${index}`, "", { type: "tool_call", toolName: "Read" }),
      );
      const before = buildDisplayItems(tools.slice(0, -1), { compact: true });
      const after = buildDisplayItems(tools, { compact: true });

      expect(after.map((item) => item.key)).toEqual(before.map((item) => item.key));
    });

    it("preserves current row keys and membership across a prepend seam", () => {
      const current = Array.from({ length: 50 }, (_, index) =>
        block(`current-${index}`, "", { type: "tool_call", toolName: "Read" }),
      );
      const older = Array.from({ length: 10 }, (_, index) =>
        block(`older-${index}`, "", { type: "tool_call", toolName: "Read" }),
      );
      const before = buildDisplayItems(current, { compact: true });
      expect(before.map((item) => item.key)).toEqual(["flow:current-0"]);
      const withSeam = [
        ...older,
        { ...current[0], compactFlowBreakBefore: true as const },
        ...current.slice(1),
      ];
      const after = buildDisplayItems(withSeam, { compact: true });

      expect(after.map((item) => item.key)).toEqual(["flow:older-0", "flow:current-0"]);
      const currentRow = after[1];
      if (currentRow.kind !== "flow") throw new Error("expected flow row");
      expect(currentRow.blocks.map((item) => item.id)).toEqual(current.map((item) => item.id));
    });

    it("keeps prose, prompts, plans and subagent output as full rows", () => {
      const read = block("read", "", { type: "tool_call", toolName: "Read" });
      const plan = block("plan", "", { type: "tool_call", toolName: "ExitPlanMode" });
      const agentOutput = block("agent-out", "[]", {
        type: "tool_result",
        sourceToolName: "Agent",
      });
      const code = block("code", "x = 1", { type: "code" });
      const items = buildDisplayItems([read, plan, read, agentOutput, read, code], {
        compact: true,
      });

      expect(items.map((item) => item.key)).toEqual([
        "flow:read",
        "plan",
        "flow:read#1",
        "agent-out",
        "flow:read#2",
        "code",
      ]);
    });

    it("keeps a spawned conversation's card out of the compact flow", () => {
      const read = block("read", "", { type: "tool_call", toolName: "Read" });
      const spawn = block("spawn", "", {
        type: "tool_call",
        toolName: "mcp__cadencr-project__project_spawn_session",
      });
      const items = buildDisplayItems([read, spawn, read], { compact: true });

      expect(items.map((item) => item.key)).toEqual(["flow:read", "spawn", "flow:read#1"]);
    });

    it("drops a run with no step to draw instead of yielding an empty row", () => {
      const todo = block("todo", "", { type: "tool_call", toolName: "TodoWrite" });
      const bash = block("bash", "", { type: "tool_call", toolName: "Bash" });
      const items = buildDisplayItems(
        [block("a", "before"), todo, block("b", "after"), todo, bash],
        { compact: true },
      );

      expect(items.map((item) => item.key)).toEqual(["a", "b", "flow:todo"]);
      expect(countRenderableDisplayRows([block("a", "before"), todo], { compactMode: true })).toBe(
        1,
      );
    });

    it("starts a fresh row after every flow-breaking row", () => {
      const tools = Array.from({ length: 3 }, (_, index) =>
        block(`tool-${index}`, "", { type: "tool_call", toolName: "Read" }),
      );
      const user = block("user", "continue", { type: "user_message" });
      const items = buildDisplayItems([...tools, user, ...tools.slice(0, 2)], { compact: true });

      expect(items.map((item) => item.kind)).toEqual(["flow", "block", "flow"]);
      expect(items.map((item) => item.key)).toEqual(["flow:tool-0", "user", "flow:tool-0#1"]);
    });
  });

  it("keeps truncated generic results hidden like any other generic result", () => {
    const screenshot = block("screenshot", '[{"type":"image","source":{"data":"iVBOR…', {
      type: "tool_result",
      sourceToolName: "mcp__chrome-devtools__take_screenshot",
      truncatedContent: true,
    });
    const read = block("large-read", "preview", {
      type: "tool_result",
      sourceToolName: "Read",
      truncatedContent: true,
    });
    const call = block("call", "", {
      type: "tool_call",
      toolName: "mcp__chrome-devtools__take_screenshot",
    });

    expect(filterRenderableBlocks([screenshot, read])).toEqual([]);
    expect(countRenderableDisplayRows([screenshot, read], { compactMode: true })).toBe(0);
    // The hidden result no longer splits the compact run around it.
    const items = buildDisplayItems(filterRenderableBlocks([call, screenshot, call]), {
      compact: true,
    });
    expect(items.map((item) => item.kind)).toEqual(["flow"]);
  });

  it("keeps truncated runtime-plumbing calls hidden", () => {
    const call = block("plumbing", "{}", {
      type: "tool_call",
      toolName: "update_plan",
      truncatedContent: true,
    });

    expect(filterRenderableBlocks([call])).toEqual([]);
  });

  it("keeps truncated subagent output as a standalone gated row", () => {
    const result = block("large-agent", "preview", {
      type: "tool_result",
      sourceToolName: "Agent",
      truncatedContent: true,
    });

    expect(filterRenderableBlocks([result])).toEqual([result]);
    expect(buildDisplayItems([result], { compact: true })).toEqual([
      expect.objectContaining({ kind: "block", key: "large-agent", block: result }),
    ]);
  });

  it("folds truncated tool previews into the run (their line shows the name only)", () => {
    const patch = block("partial-patch", "preview", {
      type: "tool_call",
      toolName: "apply_patch",
      toolArgs: JSON.stringify({ patchText: "*** Begin Patch\n*** Update File: a.ts\n@@\n-old" }),
      truncatedContent: true,
    });
    const bash = block("partial-command", "preview", {
      type: "tool_call",
      toolName: "Bash",
      toolArgs: JSON.stringify({ command: "printf partial" }),
      truncatedContent: true,
    });

    expect(buildDisplayItems([patch, bash], { compact: true })).toEqual([
      expect.objectContaining({ kind: "flow", key: "flow:partial-patch", blocks: [patch, bash] }),
    ]);
  });
});

describe("flowStreamingBlockId", () => {
  const run = [
    block("read", "", { type: "tool_call", toolName: "Read" }),
    block("think", "…", { type: "thinking" }),
  ];

  it("hands the live block's id only to the run that ends on it", () => {
    expect(flowStreamingBlockId(run, "think")).toBe("think");
    // An earlier step of the run, another row's block, or no stream at all:
    // the row keeps `undefined` so its memo holds while the stream moves on.
    expect(flowStreamingBlockId(run, "read")).toBeUndefined();
    expect(flowStreamingBlockId(run, "elsewhere")).toBeUndefined();
    expect(flowStreamingBlockId(run, null)).toBeUndefined();
  });
});

describe("replyOpenerBlockId", () => {
  const prompt = block("prompt", "hi", { type: "user_message" });

  it("names the streaming text that opens a reply", () => {
    expect(replyOpenerBlockId([prompt, block("answer", "LEDGER")], "answer")).toBe("answer");
    // A transcript whose first row is the reply (history before it not loaded).
    expect(replyOpenerBlockId([block("answer", "LEDGER")], "answer")).toBe("answer");
  });

  it("names nothing once the reply already shows something", () => {
    const tool = block("read", "", { type: "tool_call", toolName: "Read" });
    const thinking = block("think", "…", { type: "thinking" });
    expect(replyOpenerBlockId([prompt, tool, block("after", "x")], "after")).toBeNull();
    expect(replyOpenerBlockId([prompt, thinking, block("after", "x")], "after")).toBeNull();
    expect(replyOpenerBlockId([prompt, block("a", "x"), block("b", "y")], "b")).toBeNull();
  });

  it("names nothing for a non-text block or when nothing streams", () => {
    const thinking = block("think", "…", { type: "thinking" });
    expect(replyOpenerBlockId([prompt, thinking], "think")).toBeNull();
    expect(replyOpenerBlockId([prompt, block("answer", "x")], null)).toBeNull();
    expect(replyOpenerBlockId([prompt, block("answer", "x")], "prompt")).toBeNull();
  });
});

describe("liveDisplayItemKey", () => {
  const items = buildDisplayItems(
    [
      block("read", "", { type: "tool_call", toolName: "Read" }),
      block("answer", "Done."),
      block("bash", "", { type: "tool_call", toolName: "Bash" }),
    ],
    { compact: true },
  );

  it("keys only the last row while the turn runs", () => {
    const last = items.at(-1);
    expect(last?.kind).toBe("flow");
    expect(liveDisplayItemKey(items, true)).toBe(last?.key);
    // An earlier run is settled even mid-turn: it shows its reasons.
    expect(liveDisplayItemKey(items, true)).not.toBe(items[0].key);
  });

  it("keys nothing once the turn ends, or in an empty stream", () => {
    expect(liveDisplayItemKey(items, false)).toBeNull();
    expect(liveDisplayItemKey([], true)).toBeNull();
  });
});

describe("history gap rows", () => {
  const read = (id: string): AgentBlockData =>
    block(id, "", { type: "tool_call", toolName: "Read" });
  const gaps = [{ id: "g1", afterId: 10, beforeId: 500 }];

  it("sits right before the first row past the gap", () => {
    const items = buildDisplayItems([block("msg-10", "first"), block("msg-500", "latest")], {
      compact: false,
      gaps,
    });
    expect(items.map((item) => item.key)).toEqual(["msg-10", "gap:g1", "msg-500"]);
  });

  it("splits a compact run that would otherwise span it", () => {
    const items = buildDisplayItems([read("msg-11"), read("msg-500"), read("msg-501")], {
      compact: true,
      gaps,
    });
    expect(items.map((item) => item.kind)).toEqual(["flow", "gap", "flow"]);
    expect(displayItemBlocks(items[1])).toEqual([]);
  });

  it("is counted as a row", () => {
    const blocks = [block("msg-10", "first"), block("msg-500", "latest")];
    expect(countRenderableDisplayRows(blocks, undefined, gaps)).toBe(3);
  });

  it("places a summary recap by the first step it folds", () => {
    const recap = block("tool-summary-msg-600", "", {
      type: "tool_summary",
      childBlocks: [read("msg-600")],
    });
    const items = buildDisplayItems([block("msg-10", "first"), recap], { compact: false, gaps });
    expect(items.map((item) => item.key)).toEqual(["msg-10", "gap:g1", recap.id]);
  });
});
