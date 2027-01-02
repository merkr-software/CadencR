import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CommentThread, PrAutopilot, PrMergeStatus, PrStatusSnapshot } from "@/api/generated";
import { __resetStableReadRequestsForTests } from "@/api/stable-read-requests";
import type { AttentionState } from "@/lib/sidebar-attention";
import { useGitStatusStore } from "@/stores/useGitStatusStore";
import { usePrStatusStore } from "@/stores/usePrStatusStore";
import { server } from "@/test/msw-server";
import { usePrAutopilotStore } from "@/stores/pr-autopilot-store";
import { gitStatus } from "@/test-fixtures/git-status";
import { prAutopilot } from "@/test-fixtures/pr-autopilot";
import { mergeStatus } from "@/test-fixtures/pr-merge-status";
import { branchPr, checks, prSnapshot, prSummary } from "@/test-fixtures/pr-status-snapshot";
import { act, render, screen, waitFor, within } from "@/test-utils";
import type { HomeConversation } from "./home-conversation";
import { HomePullRequests } from "./HomePullRequests";
import type { HomeNavigation } from "./useHomeNavigation";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigate: () => vi.fn(),
}));

const navigation = {
  askAgent: vi.fn(),
  runGit: vi.fn(),
  openPr: vi.fn(),
} as Partial<HomeNavigation> as HomeNavigation;

const RED = checks({ lint: "passing", "unit tests": "failing", e2e: "failing" });
const BLOCKED = mergeStatus({ readiness: "blocked", actions: [], reasons: ["Checks failing"] });

const THREAD: CommentThread = {
  id: "t1",
  file: "src/payments/retry.ts",
  line: 42,
  side: "new",
  outdated: false,
  resolved: false,
  comments: [
    {
      author: { username: "tom", display_name: "Tom Keller" },
      body_markdown: "Cap the **delay** here?",
      created_at: "2026-10-01T00:00:00Z",
      url: "https://forge.test/t/1",
    },
  ],
};

/** The forge: how each pull request can merge, by number, and the review's threads. */
function serve(merge: Record<number, PrMergeStatus | "down">, threads: CommentThread[] = []) {
  const asked: number[] = [];
  server.use(
    http.get("*/api/git/pr/merge-status", ({ request }) => {
      const number = Number(new URL(request.url).searchParams.get("pr_number"));
      asked.push(number);
      const status = merge[number];
      return status === "down" || !status
        ? HttpResponse.json({ error: "Forge rate limit reached" }, { status: 502 })
        : HttpResponse.json({ ...status, pr_number: number });
    }),
    http.get("*/api/git/pr/comments", () =>
      HttpResponse.json({ feature_id: 1, fetched_at: 1, threads }),
    ),
    http.get("*/api/git/pr/ci-brief", ({ request }) =>
      HttpResponse.json({
        text: `CI is failing on #${new URL(request.url).searchParams.get("pr_number")}`,
      }),
    ),
    http.get("*/api/git/path-prefix", () => HttpResponse.json({ prefix: null, root: null })),
  );
  return asked;
}

function block(state: AttentionState = "idle", active = true) {
  const conversation: HomeConversation = {
    featureId: 1,
    layoutFeatureId: 1,
    projectId: 2,
    sessionKey: "ws-feature-1",
    hasGit: true,
    providers: undefined,
    state,
    active,
  };
  return <HomePullRequests conversation={conversation} navigation={navigation} />;
}

function show(snapshot: PrStatusSnapshot, status = gitStatus()) {
  usePrStatusStore.setState({ byFeature: { 1: snapshot } });
  useGitStatusStore.getState().setStatus(status);
  return render(block());
}

/** The step to take, on its own ground. */
function next(): HTMLElement {
  const step = document.querySelector<HTMLElement>("[data-home-pr-next]");
  if (!step) throw new Error("no next step");
  return step;
}

beforeEach(() => {
  vi.clearAllMocks();
  // A development build answers a repeated read from memory for a moment.
  __resetStableReadRequestsForTests();
  usePrStatusStore.setState(usePrStatusStore.getInitialState());
  useGitStatusStore.setState(useGitStatusStore.getInitialState());
  usePrAutopilotStore.setState({ ...usePrAutopilotStore.getInitialState(), loaded: true });
});

describe("HomePullRequests", () => {
  it("leads with the step to take, and hands it to the agent", async () => {
    serve({ 42: BLOCKED });
    const { user, rerender } = show(prSnapshot({ ci: RED }));
    expect(within(next()).getByText("Fix CI")).toBeInTheDocument();
    expect(next()).toHaveTextContent("unit tests");
    expect(next()).not.toHaveTextContent("lint");

    await user.click(within(next()).getByRole("button", { name: "Send to agent" }));
    // The service words it, as it does when it sends the agent itself.
    await waitFor(() =>
      expect(navigation.askAgent).toHaveBeenCalledExactlyOnceWith("CI is failing on #42"),
    );
    // Given away: it asks for nothing until the agent is done with it.
    expect(within(next()).getByRole("status")).toHaveTextContent("Sent to the agent");
    rerender(block("working"));
    expect(within(next()).queryByRole("button", { name: "Send to agent" })).toBeNull();
    rerender(block());
    expect(await within(next()).findByRole("button", { name: "Send to agent" })).toBeEnabled();
  });

  it("keeps the steps after it in reach, and says what is already fine", async () => {
    serve({ 42: BLOCKED }, [THREAD]);
    const pr = prSummary({ review_state: "changes_requested" });
    const { user } = show(
      prSnapshot({ pr, ci: RED, unresolved_threads: 1 }),
      gitStatus({ ahead_of_remote: 2 }),
    );
    await user.click(within(next()).getByRole("button", { name: "Push" }));
    expect(navigation.runGit).toHaveBeenCalledExactlyOnceWith("push");

    const later = document.querySelector<HTMLElement>("[data-home-pr-later]");
    expect(within(later!).getAllByRole("listitem")).toHaveLength(2);
    expect(later).toHaveTextContent(/Fix CI.*Address review.*1 unresolved thread/);
  });

  it("shows what the reviewers said, and sends it whole", async () => {
    serve({ 42: BLOCKED }, [THREAD]);
    const pr = prSummary({ review_state: "changes_requested" });
    const { user } = show(
      prSnapshot({ pr, ci: checks({ lint: "passing" }), unresolved_threads: 1 }),
    );
    expect(await within(next()).findByText("Tom Keller")).toBeInTheDocument();
    expect(next()).toHaveTextContent("Cap the delay here?");
    expect(next()).toHaveTextContent("retry.ts:42");
    expect(screen.getByText("checks passing", { exact: false })).toBeInTheDocument();

    const send = await within(next()).findByRole("button", { name: "Send to agent" });
    await waitFor(() => expect(send).toBeEnabled());
    await user.click(send);
    expect(navigation.askAgent).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("src/payments/retry.ts"),
    );
  });

  it("offers the merge once nothing stands in the way", async () => {
    serve({ 42: mergeStatus() });
    show(prSnapshot({ pr: prSummary({ review_state: "approved" }) }));
    expect(await within(next()).findByRole("button", { name: "Merge" })).toBeInTheDocument();
    expect(next()).toHaveTextContent("Into main");
  });

  it("says why the forge did not answer, and asks again", async () => {
    const answers: Record<number, PrMergeStatus | "down"> = { 42: "down" };
    serve(answers);
    const { user } = show(prSnapshot());
    expect(await within(next()).findByText("Forge rate limit reached")).toBeInTheDocument();

    answers[42] = mergeStatus();
    await user.click(within(next()).getByRole("button", { name: "Retry" }));
    expect(await within(next()).findByRole("button", { name: "Merge" })).toBeInTheDocument();
  });

  it("asks the forge about the one in front only, until another is unfolded", async () => {
    const asked = serve({ 42: BLOCKED, 43: BLOCKED });
    const { user } = show(
      prSnapshot({
        pr: prSummary({ review_state: "pending" }),
        other_prs: [
          branchPr(
            { number: 43, title: "Answer the webhook", source_branch: "feature/refund" },
            { ci: RED },
          ),
          branchPr({ number: 40, title: "Two decimals", state: "merged" }),
        ],
      }),
    );
    // The one that needs the user comes first, with the branch it is on.
    expect(next().closest("[data-home-pr]")).toHaveAttribute("data-home-pr", "43");
    expect(screen.getByText("feature/refund")).toBeInTheDocument();
    await waitFor(() => expect(asked).toEqual([43]));

    await user.click(
      screen.getByRole("button", { name: /Retry failed cards.*waiting for review/i }),
    );
    await waitFor(() => expect(asked).toEqual([43, 42]));
    await user.click(screen.getByRole("button", { name: /Two decimals.*merged/i }));
    expect(navigation.openPr).toHaveBeenCalledExactlyOnceWith(40);
  });

  it("asks the forge nothing while it is out of sight", async () => {
    const asked = serve({ 42: mergeStatus() });
    usePrStatusStore.setState({ byFeature: { 1: prSnapshot() } });
    const { rerender } = render(block("idle", false));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked).toEqual([]);

    rerender(block());
    await waitFor(() => expect(asked).toEqual([42]));
  });

  it("proposes a branch that has no pull request", async () => {
    const { user } = show(prSnapshot({ pr: null }));
    expect(next()).toHaveTextContent("3 commits ahead of main");
    await user.click(within(next()).getByRole("button", { name: /Create/ }));
    expect(navigation.runGit).toHaveBeenCalledExactlyOnceWith("pr");
  });

  it("asks to connect a forge it cannot read, and proposes nothing until then", () => {
    show(prSnapshot({ pr: null, setup_required: true, error: "No GitHub token" }));
    expect(next()).toHaveTextContent("No GitHub token");
    expect(screen.getByRole("button", { name: "Connect a provider" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Create/ })).toBeNull();
  });
});

/** The service: what it lists, and what it is asked to change. */
function serveAutopilot(first: PrAutopilot | null, held?: Promise<void>) {
  let current = first;
  const asked: string[] = [];
  const answer = (verb: string, next: PrAutopilot | null) => async (): Promise<Response> => {
    asked.push(verb);
    await held;
    current = next;
    return HttpResponse.json(next ?? { stopped: true });
  };
  server.use(
    http.get("*/api/pr-autopilots", () => HttpResponse.json(current ? [current] : [])),
    http.put("*/api/features/1/pr-autopilot", answer("on", prAutopilot())),
    http.delete("*/api/features/1/pr-autopilot", answer("off", null)),
    http.post("*/api/features/1/pr-autopilot/resume", answer("resume", prAutopilot())),
  );
  if (first) usePrAutopilotStore.setState({ byFeature: { 1: first } });
  return asked;
}

function toggle(): HTMLElement {
  return screen.getByRole("switch", { name: "The agent takes care of CI" });
}

describe("HomePullRequests, looked after by the agent", () => {
  it("says what it allows before it is turned on, and follows the service", async () => {
    serve({ 42: BLOCKED });
    let answer = (): void => {};
    const asked = serveAutopilot(null, new Promise((resolve) => (answer = resolve)));
    const { user } = show(prSnapshot({ ci: RED }));
    expect(toggle()).not.toBeChecked();
    expect(toggle()).toHaveAccessibleDescription(
      /commits and pushes to feature\/retry only\. You merge\. Works while Cadencr is open/,
    );

    await user.click(toggle());
    expect(toggle()).not.toBeChecked();
    expect(toggle()).toBeDisabled();
    answer();
    await waitFor(() => expect(toggle()).toBeChecked());
    expect(toggle()).toBeEnabled();
    expect(within(next()).queryByText("Fix CI")).toBeNull();

    toggle().focus();
    await user.keyboard(" ");
    await waitFor(() => expect(toggle()).not.toBeChecked());
    expect(within(next()).getByText("Fix CI")).toBeInTheDocument();
    expect(asked).toEqual(["on", "off"]);
  });

  it("asks nothing of the user while the agent repairs the checks", () => {
    serve({ 42: BLOCKED });
    serveAutopilot(prAutopilot({ state: "fixing", reason: null, attempts: 1 }));
    show(prSnapshot({ ci: RED }));
    expect(within(next()).getByText("The agent is fixing CI")).toBeInTheDocument();
    expect(within(next()).queryByRole("button", { name: /Send to agent/ })).toBeNull();
    expect(screen.getByText("Attempt 1 of 3")).toBeInTheDocument();
    // Said once: the step has it, the switch does not repeat it.
    expect(screen.getAllByText("The agent is fixing CI")).toHaveLength(1);
  });

  it("does not call it ready while the agent still has checks to repair", async () => {
    // Nothing requires the checks there: the forge takes the merge even so.
    serve({ 42: mergeStatus({}) });
    show(prSnapshot({ ci: RED }));
    expect(await screen.findByRole("button", { name: /Merge/ })).toBeInTheDocument();
    act(() => usePrAutopilotStore.setState({ byFeature: { 1: prAutopilot({ state: "fixing" }) } }));
    expect(screen.queryByRole("button", { name: /Merge/ })).toBeNull();
  });

  it("says why it gave up, and starts over when asked", async () => {
    serve({ 42: BLOCKED });
    const given = { state: "handed_over", reason: "attempts_exhausted", attempts: 3 } as const;
    const asked = serveAutopilot(prAutopilot(given));
    const { user } = show(prSnapshot({ ci: RED }));
    expect(next()).toHaveTextContent("Over to you: CI is still red");
    expect(next()).toHaveTextContent("The agent tried 3 times");

    await user.click(within(next()).getByRole("button", { name: "Let it try again" }));
    await waitFor(() => expect(next()).toHaveTextContent("The agent will fix CI"));
    expect(asked).toEqual(["resume"]);
  });

  it("does not call CI red while it runs again after the agent gave up", () => {
    serve({ 42: BLOCKED });
    serveAutopilot(prAutopilot({ state: "handed_over", reason: "user_stopped", attempts: 1 }));
    show(
      prSnapshot({
        ci: { state: "running", checks: [{ name: "unit", state: "running", url: null }] },
      }),
    );
    expect(screen.getByText(/The agent no longer fixes CI/)).toBeInTheDocument();
    expect(screen.queryByText(/CI is still red/)).toBeNull();
    expect(screen.getByRole("button", { name: "Let it try again" })).toBeEnabled();
  });

  it("keeps the switch off limits while the service did not say where it stands", async () => {
    serve({ 42: BLOCKED });
    serveAutopilot(null);
    usePrAutopilotStore.setState({ loaded: false, error: "Service unavailable" });
    const { user } = show(prSnapshot({ ci: RED }));
    expect(toggle()).toBeDisabled();
    await user.click(within(screen.getByRole("alert")).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(toggle()).toBeEnabled());
  });
});
