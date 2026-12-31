import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionGoal } from "@/api/generated";
import { ComposerGoal } from "@/components/agent-session/ComposerGoal";
import { FeatureLayoutProvider } from "@/components/feature-layout/FeatureLayoutContext";
import { forgetAskedChange } from "@/components/goal/useGoalActions";
import { activateFeatureTab, useFeatureLayoutStore } from "@/stores/feature-layout-store";
import { server } from "@/test/msw-server";
import { fireEvent, render, screen, waitFor } from "@/test-utils";
import { HomeGoal } from "./HomeGoal";

const beside = vi.hoisted(() => ({ current: new Set<string>() }));
vi.mock("./home-beside", () => ({ useHomeBeside: () => beside.current }));

const GOAL: SessionGoal = {
  session_id: 7,
  objective: "Make every test pass",
  status: "active",
  tokens_used: 12_400,
  token_budget: 31_000,
  time_used_seconds: 65,
  note: "Two suites left",
  actions: ["pause", "stop"],
};

/** The service: one goal, and what is asked of it. */
function serve(goal: SessionGoal | null) {
  const asked: unknown[] = [];
  server.use(
    http.get("*/api/sessions/7/goal", () => HttpResponse.json(goal)),
    http.post("*/api/sessions/7/goal/actions", async ({ request }) => {
      asked.push(await request.json());
      return HttpResponse.json({ accepted: true });
    }),
  );
  return asked;
}

const show = () => render(<HomeGoal featureId={1} sessionDbId={7} working active />);

const PAUSE_KEYS = { key: "g", code: "KeyG", metaKey: true, altKey: true };

/** Home and the composer, with the focus on one of their two tabs. */
function showBoth(focused: "agent" | "home") {
  activateFeatureTab(1, focused);
  return render(
    <FeatureLayoutProvider featureId={1}>
      <ComposerGoal sessionProps={{ sessionId: 7 }} isAgentWorking agentTabActive />
      <HomeGoal featureId={1} sessionDbId={7} working active />
    </FeatureLayoutProvider>,
  );
}

afterEach(() => {
  beside.current = new Set();
  useFeatureLayoutStore.setState({ features: {} });
  forgetAskedChange(7);
});

describe("HomeGoal", () => {
  it("says all the composer's section would, and acts on the goal", async () => {
    const asked = serve(GOAL);
    const { user } = show();
    expect(await screen.findByText("Make every test pass")).toBeInTheDocument();
    expect(screen.getByText("Running")).toBeInTheDocument();
    expect(screen.getByText("Two suites left")).toBeInTheDocument();
    expect(screen.getByRole("meter", { name: "Budget" })).toHaveAttribute(
      "aria-valuetext",
      "40% (12,400 of 31,000 tokens)",
    );

    await user.click(screen.getByRole("button", { name: "Pause the goal and stop the agent" }));
    await waitFor(() => expect(asked).toEqual([{ action: "pause" }]));
  });

  it("offers to read again a goal it could not read", async () => {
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
    expect(await screen.findByText("Make every test pass")).toBeInTheDocument();
  });

  it.each([
    ["agent", "beside it"],
    ["home", "beside it"],
    // Full screen, or in the agent's own pane: the composer has its section, out of sight.
    ["home", "alone"],
  ] as const)(
    "is paused once by the keys while the %s tab has the focus, %s, and its button waits with them",
    async (focused, place) => {
      if (place === "beside it") beside.current = new Set(["status"]);
      const asked = serve(GOAL);
      const { user } = showBoth(focused);
      await waitFor(() =>
        expect(screen.getAllByRole("button", { name: /Pause the goal/ })).toHaveLength(
          place === "beside it" ? 1 : 2,
        ),
      );
      const pauses = screen.getAllByRole("button", { name: /Pause the goal/ });
      fireEvent.keyDown(document.body, PAUSE_KEYS);
      await waitFor(() => pauses.forEach((pause) => expect(pause).toBeDisabled()));
      await user.click(pauses[0]);
      fireEvent.keyDown(document.body, PAUSE_KEYS);
      await waitFor(() => expect(asked).toEqual([{ action: "pause" }]));
    },
  );
});
