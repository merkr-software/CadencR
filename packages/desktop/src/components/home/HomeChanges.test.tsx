import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChangedFile, GitStatusSnapshot } from "@/api/generated";
import { useGitStatusStore } from "@/stores/useGitStatusStore";
import { server } from "@/test/msw-server";
import { gitStatus } from "@/test-fixtures/git-status";
import { act, render, screen, waitFor } from "@/test-utils";
import type { HomeConversation } from "./home-conversation";
import { HomeChanges } from "./HomeChanges";
import type { HomeNavigation } from "./useHomeNavigation";

const navigation = {
  openGit: vi.fn(),
  openFileDiff: vi.fn(),
} as Partial<HomeNavigation> as HomeNavigation;

const file = (name: string, additions: number, deletions: number): ChangedFile => ({
  file: name,
  additions,
  deletions,
  status: "M",
});

const WORKTREE = [file("src/draft.ts", 12, 3), file("src/notes.ts", 1, 0)];
const BRANCH = [file("src/retry.ts", 80, 20)];

/** The service: the files of each diff, and which diffs were asked for. */
function serve(answers: { worktree?: ChangedFile[] | "down"; branch?: ChangedFile[] } = {}) {
  const asked: (string | null)[] = [];
  server.use(
    http.get("*/api/git/changed-files", ({ request }) => {
      const mode = new URL(request.url).searchParams.get("mode");
      asked.push(mode);
      const files = mode === "branch" ? (answers.branch ?? BRANCH) : (answers.worktree ?? WORKTREE);
      return files === "down"
        ? HttpResponse.json({ error: "index is locked" }, { status: 500 })
        : HttpResponse.json(files);
    }),
  );
  return asked;
}

let featureId = 100;
let clock = 1;

function gitSays(status: Partial<GitStatusSnapshot>): void {
  useGitStatusStore
    .getState()
    .setStatus(gitStatus({ feature_id: featureId, computed_at: ++clock, ...status }));
}

/** Each case is a conversation of its own: what one unfolds stays unfolded. */
function show(status: Partial<GitStatusSnapshot>) {
  featureId += 1;
  gitSays(status);
  const conversation: HomeConversation = {
    featureId,
    layoutFeatureId: featureId,
    projectId: 2,
    sessionKey: `ws-feature-${featureId}`,
    hasGit: true,
    providers: undefined,
    state: "idle",
    active: true,
  };
  return render(<HomeChanges conversation={conversation} navigation={navigation} />);
}

const states = (): (string | undefined)[] =>
  [...document.querySelectorAll<HTMLElement>("[data-home-commit-state]")].map(
    (line) => line.dataset.homeCommitState,
  );

beforeEach(() => vi.clearAllMocks());

describe("HomeChanges", () => {
  it("says what is committed and what is not, each with its own figures", async () => {
    serve();
    const { user } = show({ uncommitted_count: 2 });

    const uncommitted = await screen.findByRole("button", { name: /^Uncommitted\s*2 files/ });
    const committed = await screen.findByRole("button", { name: /^Committed\s*1 file/ });
    expect(uncommitted).toHaveTextContent("+13-3");
    expect(committed).toHaveTextContent("+80-20");
    expect(states()).toEqual(["uncommitted", "vs-target"]);

    // What is left to commit is unfolded; the rest is one click away.
    expect(screen.getByText("draft.ts")).toBeInTheDocument();
    expect(screen.queryByText("retry.ts")).toBeNull();
    await user.click(committed);
    await user.click(await screen.findByTitle("Show the changes of src/retry.ts"));
    expect(navigation.openFileDiff).toHaveBeenCalledWith("vs-target", "src/retry.ts");
    await user.click(screen.getByTitle("Show the changes of src/draft.ts"));
    expect(navigation.openFileDiff).toHaveBeenLastCalledWith("uncommitted", "src/draft.ts");
  });

  it("says that everything is committed, over the files of the branch", async () => {
    const asked = serve();
    const { user } = show({});

    expect(screen.getByText("Everything is committed")).toBeInTheDocument();
    expect(await screen.findByText("retry.ts")).toBeInTheDocument();
    expect(states()).toEqual(["vs-target"]);
    expect(asked).toEqual(["branch"]);

    await user.click(screen.getByRole("button", { name: "Changes" }));
    expect(navigation.openGit).toHaveBeenCalledWith("vs-target");
  });

  it("leaves out the committed half of a branch without a commit of its own", async () => {
    const asked = serve();
    show({ uncommitted_count: 2, ahead_of_target: 0 });

    expect(await screen.findByText("draft.ts")).toBeInTheDocument();
    expect(states()).toEqual(["uncommitted"]);
    expect(asked).toEqual(["worktree"]);
  });

  it("reads no diff until there is one to show", async () => {
    const asked = serve();
    show({ ahead_of_target: 0 });
    expect(screen.getByText("Everything is committed")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /committed/ })).toBeNull();

    act(() => gitSays({ ahead_of_target: 1 }));
    expect(await screen.findByText("retry.ts")).toBeInTheDocument();
    expect(asked).toEqual(["branch"]);
  });

  it("follows a commit, and keeps folded what the user folded", async () => {
    serve();
    const { user } = show({ uncommitted_count: 2, ahead_of_target: 0 });
    await user.click(await screen.findByRole("button", { name: /^Uncommitted\s*2 files/ }));
    await waitFor(() => expect(screen.queryByText("draft.ts")).toBeNull());

    act(() => gitSays({ ahead_of_target: 1 }));
    expect(screen.getByText("Everything is committed")).toBeInTheDocument();
    expect(await screen.findByText("retry.ts")).toBeInTheDocument();

    act(() => gitSays({ uncommitted_count: 2, ahead_of_target: 1 }));
    const uncommitted = await screen.findByRole("button", { name: /^Uncommitted/ });
    expect(uncommitted).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("Committed")).toBeInTheDocument();
  });

  it("has nothing to unfold for commits that cancel out", async () => {
    serve({ branch: [] });
    show({ ahead_of_target: 2 });

    expect(await screen.findByText("0 files")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /committed/ })).toBeNull();
  });

  it("puts a conflict above what is not committed", async () => {
    serve();
    const { user } = show({ uncommitted_count: 2, conflict_count: 1 });

    const conflict = screen.getByRole("button", { name: "1 file in conflict" });
    const uncommitted = await screen.findByRole("button", { name: /^Uncommitted/ });
    expect(conflict.compareDocumentPosition(uncommitted)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    await user.click(conflict);
    expect(navigation.openGit).toHaveBeenCalledWith("uncommitted");
  });

  it("still says the code is not committed when its diff cannot be read", async () => {
    const answers: Parameters<typeof serve>[0] = { worktree: "down" };
    serve(answers);
    const { user } = show({ uncommitted_count: 2, ahead_of_target: 0 });

    expect(await screen.findByRole("alert")).toHaveTextContent("index is locked");
    expect(screen.getByText("Uncommitted")).toBeInTheDocument();

    answers.worktree = WORKTREE;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(await screen.findByText("draft.ts")).toBeInTheDocument();
  });
});
