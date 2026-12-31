import { afterEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import type { SessionGoal } from "@/api/generated";
import { server } from "@/test/msw-server";
import { act, fireEvent, render, screen, waitFor, within } from "@/test-utils";
import { ComposerStack, StackSection } from "@/components/composer/ComposerStack";
import { ComposerGoal } from "./ComposerGoal";

const inHome = vi.hoisted(() => ({ current: new Set<string>() }));
vi.mock("@/components/home/home-beside", () => ({ useHomeBeside: () => inHome.current }));

const GOAL: SessionGoal = {
  session_id: 7,
  objective: "Make every test pass",
  status: "active",
  tokens_used: 12_400,
  token_budget: null,
  time_used_seconds: 65,
  note: null,
  actions: ["pause", "resume", "stop"],
};

/** The service: one goal, and the changes asked of it. */
function serve(first: Partial<SessionGoal> | null, afterAction?: Partial<SessionGoal> | null) {
  let goal = first && { ...GOAL, ...first };
  const asked: unknown[] = [];
  server.use(
    http.get("*/api/sessions/7/goal", () => HttpResponse.json(goal)),
    http.post("*/api/sessions/7/goal/actions", async ({ request }) => {
      asked.push(await request.json());
      if (afterAction !== undefined) goal = afterAction && { ...GOAL, ...afterAction };
      return HttpResponse.json({ accepted: true });
    }),
  );
  return asked;
}

interface Shown {
  working?: boolean;
  sessionId?: number;
  /** Beside enough sections for the stack to fold this one. */
  crowded?: boolean;
}

function stack({ working = false, sessionId, crowded = false }: Shown) {
  return (
    <ComposerStack>
      {crowded &&
        ["One", "Two"].map((name) => (
          <StackSection key={name} tone="neutral" label={name} title={name} summary={name} />
        ))}
      <ComposerGoal sessionProps={{ sessionId }} isAgentWorking={working} agentTabActive />
    </ComposerStack>
  );
}

const show = (shown: Shown = {}) => render(stack({ sessionId: 7, ...shown }));

const section = () => screen.findByRole("region", { name: "Goal" });

afterEach(() => {
  vi.useRealTimers();
  inHome.current = new Set();
});

describe("ComposerGoal", () => {
  it("shows the goal, its state and what it used, and no share without a budget", async () => {
    serve({});
    show({ working: true });
    const goal = await section();
    expect(goal).toHaveTextContent("Goal · Running");
    expect(goal).toHaveTextContent("Make every test pass");
    expect(goal).toHaveTextContent("12.4K tokens");
    expect(goal).toHaveTextContent("1m 5s");
    expect(goal).not.toHaveTextContent("%");
    expect(screen.queryByRole("meter")).not.toBeInTheDocument();
  });

  it("shows the share of a budget the goal has", async () => {
    serve({ token_budget: 31_000 });
    show({ working: true });
    expect(await screen.findByRole("meter", { name: "Budget" })).toHaveAttribute(
      "aria-valuetext",
      "40% (12,400 of 31,000 tokens)",
    );
  });

  it("invents no figure the provider did not give", async () => {
    serve({ tokens_used: null, time_used_seconds: null, token_budget: 31_000 });
    show({ working: true });
    expect(await section()).not.toHaveTextContent(/Budget|tokens|\ds/);
  });

  it("renders nothing without a goal, or before the conversation exists", async () => {
    let reads = 0;
    server.use(
      http.get("*/api/sessions/:id/goal", () => {
        reads += 1;
        return HttpResponse.json(null);
      }),
    );
    const { unmount } = show({ sessionId: undefined });
    unmount();
    expect(reads).toBe(0);
    show();
    await waitFor(() => expect(reads).toBe(1));
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
  });

  it("pauses, and only shows it once the service says so", async () => {
    const asked = serve({}, { status: "paused", actions: ["resume", "stop"] });
    const { user } = show({ working: true });
    await user.click(await screen.findByRole("button", { name: /Pause the goal/ }));
    await waitFor(() => expect(screen.getByRole("region")).toHaveTextContent("Goal · Paused"));
    expect(asked).toEqual([{ action: "pause" }]);
    expect(screen.getByRole("button", { name: "Resume the goal" })).toBeEnabled();
  });

  it("keeps an accepted resume pending until the goal shows it", async () => {
    const asked = serve({ status: "paused", actions: ["resume", "stop"] });
    const { user, rerender } = show();
    await user.click(await screen.findByRole("button", { name: "Resume the goal" }));
    await waitFor(() => expect(asked).toEqual([{ action: "resume" }]));
    // The agent took the prompt; the goal has not moved yet.
    rerender(stack({ sessionId: 7, working: true }));
    const resume = screen.getByRole("button", { name: "Resume the goal" });
    expect(resume).toBeDisabled();
    expect(resume).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("region")).toHaveTextContent("Goal · Paused");
  });

  it("ends a resume that only sets the agent to work again", async () => {
    serve({});
    const { user, rerender } = show();
    await user.click(await screen.findByRole("button", { name: "Resume the goal" }));
    rerender(stack({ sessionId: 7, working: true }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Pause/ })).toBeEnabled());
  });

  it("removes the line once the goal is stopped", async () => {
    const asked = serve({}, null);
    const { user } = show({ working: true });
    await user.click(await screen.findByRole("button", { name: "Stop the goal and the agent" }));
    await waitFor(() => expect(screen.queryByRole("region")).not.toBeInTheDocument());
    expect(asked).toEqual([{ action: "stop" }]);
  });

  it("gives the buttons back when the provider refuses", async () => {
    serve({});
    server.use(
      http.post("*/api/sessions/7/goal/actions", () =>
        HttpResponse.json({ error: "refused", code: "GOAL_CHANGE_FAILED" }, { status: 502 }),
      ),
    );
    const { user } = show({ working: true });
    const pause = await screen.findByRole("button", { name: /Pause the goal/ });
    await user.click(pause);
    await waitFor(() => expect(pause).toBeEnabled());
    expect(screen.getByRole("region")).toHaveTextContent("Goal · Running");
  });

  it("offers to resume an active goal the agent no longer works on", async () => {
    serve({});
    show();
    const goal = await section();
    expect(goal).toHaveTextContent("Goal · Waiting");
    expect(goal).toHaveTextContent(/returns to this goal with your next message/);
    expect(within(goal).getByRole("button", { name: "Resume the goal" })).toBeEnabled();
    expect(within(goal).queryByRole("button", { name: /Pause/ })).not.toBeInTheDocument();
  });

  it("stays running through the gap between two turns of a goal", async () => {
    serve({});
    const { rerender } = show({ working: true });
    await section();
    vi.useFakeTimers();
    rerender(stack({ sessionId: 7, working: false }));
    expect(screen.getByRole("region")).toHaveTextContent("Goal · Running");
    act(() => vi.advanceTimersByTime(1_500));
    expect(screen.getByRole("region")).toHaveTextContent("Goal · Waiting");
  });

  it.each([
    ["blocked", ["resume", "stop"], "Blocked", /what it is missing, then resume/],
    ["blocked", ["stop"], "Blocked", /what it is missing\.$/],
    ["blocked", [], "Blocked", /give the agent a new goal/],
    ["usage_limited", ["resume", "stop"], "Usage limit reached", /Resume the goal once/],
    ["usage_limited", [], "Usage limit reached", /can go on once/],
    ["budget_limited", ["stop"], "Budget used up", /give the agent a new goal/],
  ] as const)("says what to do when %s with %j", async (status, actions, state, advice) => {
    serve({ status, actions: [...actions], note: "Needs the staging key" });
    show();
    const goal = await section();
    expect(goal).toHaveTextContent(`Goal · ${state}`);
    expect(goal).toHaveTextContent("Needs the staging key");
    expect(goal).toHaveTextContent(advice);
    expect(within(goal).queryAllByRole("button", { name: /Resume|Stop/ })).toHaveLength(
      actions.length,
    );
  });

  it.each([
    ["complete", "Reached"],
    ["blocked", "Blocked"],
  ] as const)("hides a %s goal that is over", async (status, state) => {
    const asked = serve({ status, actions: [] }, null);
    const { user } = show();
    expect(await section()).toHaveTextContent(`Goal · ${state}`);
    await user.click(screen.getByRole("button", { name: "Hide this goal" }));
    await waitFor(() => expect(screen.queryByRole("region")).not.toBeInTheDocument());
    expect(asked).toEqual([{ action: "dismiss" }]);
  });

  it("opens a long goal in full", async () => {
    serve({ objective: "First line\nSecond line" });
    const { user } = show();
    const objective = await screen.findByRole("button", { name: /First line/ });
    await user.click(objective);
    expect(objective).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByText(/Second line/)).toHaveLength(2);
  });

  it.each([
    ["QWERTY", "KeyG"],
    ["Dvorak", "KeyU"],
  ])("pauses and stops from the keyboard on %s, folded or not", async (_layout, code) => {
    const chord = { key: "g", code, metaKey: true, ctrlKey: false, altKey: true };
    for (const crowded of [false, true]) {
      const asked = serve({}, { status: "paused", actions: ["resume", "stop"] });
      const { unmount } = show({ working: true, crowded });
      const goal = await section();
      expect(within(goal).queryAllByRole("button", { name: /Stop the goal/ })).toHaveLength(
        crowded ? 0 : 1,
      );
      fireEvent.keyDown(document.body, chord);
      await waitFor(() => expect(asked).toEqual([{ action: "pause" }]));
      await waitFor(() => expect(goal).toHaveTextContent("Goal · Paused"));
      fireEvent.keyDown(document.body, { ...chord, key: "G", shiftKey: true });
      await waitFor(() => expect(asked).toEqual([{ action: "pause" }, { action: "stop" }]));
      unmount();
    }
  });

  it("keeps only its keys while Home shows the goal right beside", async () => {
    inHome.current = new Set(["status"]);
    const asked = serve({}, { status: "paused", actions: ["resume", "stop"] });
    show({ working: true });
    await waitFor(() => {
      fireEvent.keyDown(document.body, { key: "g", code: "KeyG", metaKey: true, altKey: true });
      expect(asked).toEqual([{ action: "pause" }]);
    });
    expect(screen.queryByRole("region", { name: "Goal" })).not.toBeInTheDocument();
  });

  it("says when the goal could not be read, until a retry answers", async () => {
    let reads = 0;
    server.use(
      http.get("*/api/sessions/7/goal", () => {
        reads += 1;
        return reads === 1
          ? HttpResponse.json({ error: "down" }, { status: 503 })
          : HttpResponse.json(GOAL);
      }),
    );
    const { user } = show();
    expect(await screen.findByRole("alert")).toHaveTextContent(/has a goal/);
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await section()).toHaveTextContent("Make every test pass");
  });
});
