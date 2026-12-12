import { afterEach, describe, expect, it, vi } from "vitest";
import type { FeaturePendingGateResponse } from "@/api/generated";
import { gateNotificationText, readNotificationBody } from "./notification-body";

function gate(
  kind: string,
  payload: Record<string, unknown>,
  extra: Partial<FeaturePendingGateResponse> = {},
): FeaturePendingGateResponse {
  return { session_id: 1, request_id: "req-1", kind, payload, ...extra };
}

const notFound = (): Error =>
  Object.assign(new Error("404"), { isAxiosError: true, response: { status: 404 } });

const bash = gate("permission", {
  tool_name: "Bash",
  tool_input: { command: "echo smoke > qa-smoke.txt", description: "Write the smoke file" },
});

describe("gateNotificationText", () => {
  it("names a permission's tool and its target", () => {
    expect(gateNotificationText(bash)).toBe("Bash: echo smoke > qa-smoke.txt");
    expect(
      gateNotificationText(
        gate("permission", {
          tool_name: "Edit",
          tool_input: { file_path: "src/cart.js", old_string: "a", new_string: "b" },
        }),
      ),
    ).toBe("Edit: src/cart.js");
  });

  it("keeps a long or multi-line command to one short line", () => {
    const text = gateNotificationText(
      gate("permission", {
        tool_name: "Bash",
        tool_input: { command: `cat <<EOF\n${"x".repeat(300)}\nEOF` },
      }),
    );
    expect(text).toMatch(/^Bash: cat <<EOF x+…$/);
    expect(text).toHaveLength(140);
  });

  it("shows a question's first question, whatever the API kind", () => {
    const questions = {
      questions: [
        { question: "Which target?", options: [{ label: "Staging" }, { label: "Prod" }] },
        { question: "Notify the team?", options: [{ label: "Yes" }] },
      ],
    };
    expect(
      gateNotificationText(
        gate("permission", { tool_name: "AskUserQuestion", tool_input: questions }),
      ),
    ).toBe("Which target?");
    expect(gateNotificationText(gate("question", { tool_input: questions }))).toBe("Which target?");
  });

  it("announces a plan with its first line, without markdown", () => {
    expect(
      gateNotificationText(
        gate("plan", {
          tool_name: "ExitPlanMode",
          tool_input: { plan: "\n# **Cart** refactor\n\n1. Split `cart.js`" },
        }),
      ),
    ).toBe("Plan ready for review: Cart refactor");
  });

  it("announces a plan without a text by its label alone", () => {
    expect(gateNotificationText(gate("plan", { tool_name: "ExitPlanMode", tool_input: {} }))).toBe(
      "Plan ready for review",
    );
  });

  it("takes a plan's title from its first line with words, as the conversation reads it", () => {
    const plan = (tool_input: Record<string, unknown>, preview?: string) =>
      gateNotificationText(gate("plan", { tool_name: "ExitPlanMode", tool_input, preview }));
    expect(plan({ plan: "```markdown\n## [Cart](https://x.test) refactor\n```" })).toBe(
      "Plan ready for review: Cart refactor",
    );
    expect(plan({ plan: "# From the input" }, "# From the preview")).toBe(
      "Plan ready for review: From the preview",
    );
  });

  it("never cuts a character in two", () => {
    const text = gateNotificationText(
      gate("permission", {
        tool_name: "Bash",
        tool_input: { command: `echo ${"😀".repeat(200)}` },
      }),
    );
    expect(Array.from(text ?? "")).toHaveLength(140);
    expect(text).toMatch(/😀…$/);
  });

  it("names nothing for a payload without a target", () => {
    expect(gateNotificationText(gate("question", { tool_input: {} }))).toBeNull();
  });
});

describe("readNotificationBody", () => {
  afterEach(() => vi.restoreAllMocks());

  const preview = vi.fn(() => Promise.resolve({ preview: "Last reply" }));

  it("tells what an open gate asks, without reading the reply", async () => {
    preview.mockClear();
    const body = await readNotificationBody("needs_input", {
      gate: () => Promise.resolve(bash),
      preview,
    });
    expect(body).toBe("Bash: echo smoke > qa-smoke.txt");
    expect(preview).not.toHaveBeenCalled();
  });

  it("keeps the latest reply for a finished turn", async () => {
    const readGate = vi.fn(() => Promise.resolve(bash));
    const body = await readNotificationBody("completed", { gate: readGate, preview });
    expect(body).toBe("Last reply");
    expect(readGate).not.toHaveBeenCalled();
  });

  it("falls back to the latest reply when no gate is open, without reporting it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(
      await readNotificationBody("needs_input", { gate: () => Promise.resolve(null), preview }),
    ).toBe("Last reply");
    expect(
      await readNotificationBody("needs_input", {
        gate: () => Promise.reject(notFound()),
        preview,
      }),
    ).toBe("Last reply");
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not describe another gate than the one notified", async () => {
    const body = await readNotificationBody("needs_input", {
      gate: () => Promise.resolve({ ...bash, request_id: "req-2" }),
      requestId: "req-1",
      preview,
    });
    expect(body).toBe("Last reply");
  });

  it("reads nothing more from a service that does not answer", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    preview.mockClear();
    const offline = Object.assign(new Error("timeout of 20000ms exceeded"), { isAxiosError: true });
    const body = await readNotificationBody("needs_input", {
      gate: () => Promise.reject(offline),
      preview,
    });
    expect(body).toBeNull();
    expect(preview).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "[notify] pending gate fetch failed:",
      "timeout of 20000ms exceeded",
    );
  });

  it("reports a gate it can't read, then falls back to the latest reply", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const body = await readNotificationBody("needs_input", {
      gate: () => Promise.reject(new Error("connection refused")),
      preview,
    });
    expect(body).toBe("Last reply");
    expect(warn).toHaveBeenCalledWith("[notify] pending gate fetch failed:", "connection refused");
  });
});
