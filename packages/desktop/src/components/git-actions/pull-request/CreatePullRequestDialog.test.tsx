import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { act, fireEvent, waitFor } from "@testing-library/react";
import { $getRoot, $getSelection, type LexicalEditor } from "lexical";

import type {
  GitStatusSnapshot,
  PrCreateRequest,
  PrCreationForge,
  PrCreationPlan,
  PrSummary,
} from "@/api/generated";
import { __resetStableReadRequestsForTests } from "@/api/stable-read-requests";
import { API_BASE_URL, server } from "@/test/msw-server";
import { render, screen } from "@/test-utils";
import { usePullRequestDraftStore } from "@/stores/pull-request-draft-store";
import { useGitStatusStore } from "@/stores/useGitStatusStore";
import CreatePullRequestDialog from "./CreatePullRequestDialog";

const mocks = vi.hoisted(() => ({
  openExternal: vi.fn(async () => true),
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock("@/lib/open-external", () => ({ openExternalUrl: mocks.openExternal }));
vi.mock("@/lib/toast", () => ({
  toast: { success: mocks.success, warning: mocks.warning, error: mocks.error },
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => mocks.navigate,
}));

const pr: PrSummary = {
  author: { username: "octocat" },
  body_markdown: "",
  head_sha: "abc",
  number: 12,
  pr_label: "Pull request",
  review_state: "none",
  source_branch: "feature/work",
  state: "open",
  target_branch: "main",
  title: "Already here",
  updated_at: "2026-12-30T00:00:00Z",
  url: "https://github.test/pr/12",
};

const plan: PrCreationPlan = {
  feature_id: 42,
  head_branch: "feature/work",
  head_sha: "abc",
  target_branch: "main",
  target_branches: ["main", "release"],
  commit_count: 2,
  push_state: "pushed",
  unpushed_count: 0,
  suggested_title: "feat: from commits",
  suggested_body: "- feat: a\n- feat: b",
  template_path: null,
  pr_label: "Pull request",
  compare_url: "https://github.test/compare",
};

const forge: PrCreationForge = {
  feature_id: 42,
  existing_pr: null,
  repository: "acme/repo",
  cross_repository: false,
  fork_parent: null,
  setup_required: false,
  error: null,
};

interface Backend {
  plan?: Partial<PrCreationPlan>;
  forge?: Partial<PrCreationForge>;
  /** Answers the drafting; by default it never does. */
  text?: (signal: AbortSignal) => Response | Promise<Response>;
  create?: (request: PrCreateRequest) => Response | Promise<Response>;
}

const created: PrCreateRequest[] = [];
const draftedFor: string[] = [];

function serve({ plan: planPatch, forge: forgePatch, text, create }: Backend): void {
  // A development build answers a repeated read from memory for a moment.
  __resetStableReadRequestsForTests();
  server.use(
    http.get(`${API_BASE_URL}/api/git/pr/creation`, ({ request }) =>
      HttpResponse.json({
        ...plan,
        target_branch: new URL(request.url).searchParams.get("target_branch") ?? "main",
        ...planPatch,
      }),
    ),
    http.get(`${API_BASE_URL}/api/git/pr/creation/forge`, () =>
      HttpResponse.json({ ...forge, ...forgePatch }),
    ),
    http.post(`${API_BASE_URL}/api/features/42/pull-request-text`, async ({ request }) => {
      draftedFor.push(((await request.json()) as { target_branch: string }).target_branch);
      return text ? text(request.signal) : new Promise<Response>(() => {});
    }),
    http.post(`${API_BASE_URL}/api/git/pr/create`, async ({ request }) => {
      const body = (await request.json()) as PrCreateRequest;
      created.push(body);
      return create
        ? create(body)
        : HttpResponse.json({ pr, already_existed: false, draft_ignored: false });
    }),
  );
}

const refusal = (code: string, error: string, status = 409): Response =>
  HttpResponse.json({ code, error }, { status });
const drafted = (): Response => HttpResponse.json({ title: "Drafted", body: "Drafted body" });

function open(props: Partial<React.ComponentProps<typeof CreatePullRequestDialog>> = {}) {
  const handlers = { onPush: vi.fn(), onCommit: vi.fn(), onOpenChange: vi.fn() };
  const view = render(
    <CreatePullRequestDialog featureId={42} pushActivity={null} {...handlers} {...props} />,
  );
  return { ...view, ...handlers };
}

const title = (): Promise<HTMLElement> => screen.findByRole("textbox", { name: "Title" });
const description = (): HTMLElement => screen.getByRole("textbox", { name: "Description" });
const descriptionEditor = (): LexicalEditor =>
  (description() as HTMLElement & { __lexicalEditor: LexicalEditor }).__lexicalEditor;
/** Types in the description, whose editor takes no simulated keys. */
const typeInDescription = (text: string): void =>
  act(() =>
    descriptionEditor().update(() => $getRoot().selectEnd().insertText(text), { discrete: true }),
  );
const caretInDescription = (): boolean => descriptionEditor().read(() => $getSelection() !== null);
const createButton = (): HTMLElement =>
  screen.getByRole("button", { name: /^Create (pull request|draft)/ });

beforeEach(() => {
  vi.clearAllMocks();
  created.length = 0;
  draftedFor.length = 0;
  usePullRequestDraftStore.setState({ drafts: new Map() });
  useGitStatusStore.setState({
    ...useGitStatusStore.getInitialState(),
    byFeature: { 42: { feature_id: 42, current_branch: "feature/work" } as GitStatusSnapshot },
  });
});
afterEach(() => useGitStatusStore.setState(useGitStatusStore.getInitialState()));

/** The live status after a commit, a push or an edit. */
const checkoutMoved = (patch: Partial<GitStatusSnapshot>): void =>
  act(() =>
    useGitStatusStore.setState({
      byFeature: {
        42: { feature_id: 42, current_branch: "feature/work", ...patch } as GitStatusSnapshot,
      },
    }),
  );

describe("CreatePullRequestDialog", () => {
  it("is usable from the commits while the text is drafted, then shows the drafted one", async () => {
    let answer: (response: Response) => void = () => {};
    serve({ text: () => new Promise<Response>((resolve) => (answer = resolve)) });
    open();
    expect(await title()).toHaveValue("feat: from commits");
    expect(await title()).toHaveFocus();
    expect(description()).toHaveTextContent("- feat: a- feat: b");
    expect(await screen.findByRole("status")).toHaveTextContent(
      "AI is writing the title and description… You can already type over it.",
    );
    expect(createButton()).toBeEnabled();
    await waitFor(() => expect(draftedFor).toEqual(["main"]));
    answer(drafted());
    await waitFor(async () => expect(await title()).toHaveValue("Drafted"));
    await waitFor(() => expect(description()).toHaveTextContent("Drafted body"));
    expect(screen.getByRole("status")).toHaveTextContent("Written by AI. Read it before");
  });

  it("sends the AI's Markdown as it came, and counts none of it as typed", async () => {
    const body =
      "## Why\r\n\r\n- [ ] `@octocat` asked, see @src/a.ts\r\n  - nested\r\n\r\n```sh\r\n/run --all\r\n```\r\n\r\n/deploy !x\r\n";
    serve({ text: () => HttpResponse.json({ title: "Drafted", body }) });
    const { user } = open();
    await waitFor(() => expect(description()).toHaveTextContent("nested"));
    expect([...usePullRequestDraftStore.getState().drafts.values()]).toEqual([
      expect.objectContaining({ title: null, body: null }),
    ]);
    await user.click(createButton());
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0].body).toBe(body.replaceAll("\r\n", "\n"));
  });

  it("keeps a description typed while the AI writes, and says so", async () => {
    let answer: (response: Response) => void = () => {};
    serve({ text: () => new Promise<Response>((resolve) => (answer = resolve)) });
    const { user } = open();
    await waitFor(() => expect(draftedFor).toHaveLength(1));
    typeInDescription("\nmine");
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("What you typed stays."),
    );
    answer(drafted());
    await waitFor(async () => expect(await title()).toHaveValue("Drafted"));
    expect(description()).toHaveTextContent("mine");
    await user.click(screen.getByRole("button", { name: "Use the AI's text" }));
    await waitFor(() => expect(description()).toHaveTextContent(/^Drafted body$/));
  });

  it("keeps the title on one line, and goes from it to the description with Enter", async () => {
    serve({ text: drafted });
    const { user } = open();
    await waitFor(async () => expect(await title()).toHaveValue("Drafted"));
    fireEvent.change(await title(), { target: { value: "One \n two" } });
    expect(await title()).toHaveValue("One two");
    expect(caretInDescription()).toBe(false);
    await user.type(await title(), "{Enter}");
    await waitFor(() => expect(caretInDescription()).toBe(true));
    expect(await title()).toHaveValue("One two");
  });

  it("never replaces what the user typed, unless asked to", async () => {
    let answer: (response: Response) => void = () => {};
    serve({ text: () => new Promise<Response>((resolve) => (answer = resolve)) });
    const { user } = open();
    await user.clear(await title());
    await user.type(await title(), "Mine");
    await waitFor(() => expect(draftedFor).toHaveLength(1));
    answer(drafted());
    await waitFor(() => expect(description()).toHaveTextContent("Drafted body"));
    expect(await title()).toHaveValue("Mine");
    await user.click(screen.getByRole("button", { name: "Use the AI's text" }));
    expect(await title()).toHaveValue("Drafted");
  });

  it("keeps the commit text and offers another try when the model fails", async () => {
    let answers = 0;
    serve({
      text: () =>
        answers++ === 0
          ? refusal("PR_TEXT_UNAVAILABLE", "claude is not installed", 502)
          : drafted(),
    });
    const { user } = open();
    expect(
      await screen.findByText(
        /Filled from your commits\. The model that names conversations and writes/,
      ),
    ).toBeInTheDocument();
    expect(await title()).toHaveValue("feat: from commits");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(async () => expect(await title()).toHaveValue("Drafted"));
  });

  it("keeps the drafted text and says only why when drafting again fails", async () => {
    let answers = 0;
    serve({
      text: () =>
        answers++ === 0
          ? drafted()
          : refusal("PR_TEXT_UNAVAILABLE", "claude is not installed", 502),
    });
    const { user } = open();
    await user.click(await screen.findByRole("button", { name: "Draft again" }));
    expect(
      await screen.findByText(/^The model that names conversations and writes/),
    ).toBeInTheDocument();
    expect(await title()).toHaveValue("Drafted");
  });

  it("sends the edited text, the picked target and the draft option once", async () => {
    let answer: (response: Response) => void = () => {};
    serve({ text: drafted, create: () => new Promise<Response>((resolve) => (answer = resolve)) });
    const { user, onOpenChange, unmount } = open();
    await waitFor(async () => expect(await title()).toHaveValue("Drafted"));
    await user.type(await title(), " and corrected");
    await user.click(screen.getByRole("button", { name: "Target branch: main" }));
    // The rows are virtualized: the search field picks the match with Enter.
    await user.type(screen.getByPlaceholderText("Search branches…"), "rel{Enter}");
    expect(
      await screen.findByRole("button", { name: "Target branch: release" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Create as a draft" }));
    await waitFor(() => expect(createButton()).toBeEnabled());
    await user.dblClick(createButton());
    fireEvent.keyDown(document.body, { key: "Enter", metaKey: true });
    expect(await screen.findByText("Creating…")).toBeInTheDocument();
    answer(HttpResponse.json({ pr, already_existed: false, draft_ignored: false }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(created).toEqual([
      {
        feature_id: 42,
        head_branch: "feature/work",
        head_sha: "abc",
        target_branch: "release",
        title: "Drafted and corrected",
        body: "Drafted body",
        draft: true,
      },
    ]);
    expect(mocks.success).toHaveBeenCalledWith("Pull request #12 created", expect.anything());
    unmount();
    expect(usePullRequestDraftStore.getState().drafts.size).toBe(0);
  });

  it("submits with the keyboard", async () => {
    serve({ text: drafted });
    open();
    await title();
    fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(created).toHaveLength(1));
  });

  it("shows the forge's own words and keeps the text when it refuses", async () => {
    serve({ text: drafted, create: () => refusal("PR_REFUSED", "head branch is protected") });
    const { user, onOpenChange, unmount } = open();
    await user.clear(await title());
    await user.type(await title(), "Mine");
    await user.click(createButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("head branch is protected");
    expect(await title()).toHaveValue("Mine");
    expect(onOpenChange).not.toHaveBeenCalled();
    // Closed and opened again, the text is still there, without the old failure.
    unmount();
    open();
    expect(await title()).toHaveValue("Mine");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says an answer that never came may hide a pull request", async () => {
    serve({ text: drafted, create: () => HttpResponse.error() });
    const { user } = open();
    await title();
    await user.click(createButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "may have been created all the same",
    );
  });

  it("offers the push instead of creating while commits are missing on the remote", async () => {
    checkoutMoved({ uncommitted_count: 1 });
    serve({ plan: { push_state: "ahead", unpushed_count: 2 } });
    const { user, onPush, onCommit } = open();
    expect(await screen.findByText(/^2 commits are not on the remote yet/)).toBeInTheDocument();
    expect(createButton()).toBeDisabled();
    fireEvent.keyDown(document.body, { key: "Enter", metaKey: true });
    await user.click(screen.getByRole("button", { name: "Push…" }));
    expect(onPush).toHaveBeenCalledOnce();
    expect(screen.getByText("1 uncommitted change will not be included.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Commit…" }));
    expect(onCommit).toHaveBeenCalledOnce();
    expect(created).toEqual([]);
  });

  it("reads the branch again once the push went through", async () => {
    serve({ plan: { push_state: "not_pushed" } });
    open({ pushActivity: "running" });
    expect(await screen.findByText("Pushing the branch…")).toBeInTheDocument();
    serve({});
    checkoutMoved({ ahead_of_target: 2 });
    await waitFor(() => expect(createButton()).toBeEnabled());
  });

  it("stops the model and asks again when a commit changes what it describes", async () => {
    const signals: AbortSignal[] = [];
    const text = (signal: AbortSignal): Promise<Response> => {
      signals.push(signal);
      return new Promise<Response>(() => {});
    };
    serve({ text });
    open();
    await waitFor(() => expect(signals).toHaveLength(1));
    serve({ plan: { head_sha: "def" }, text });
    checkoutMoved({ head_sha: "def" });
    await waitFor(() => expect(signals).toHaveLength(2));
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
    expect(screen.getByRole("status")).toHaveTextContent("AI is writing");
  });

  it("does not offer a text about former commits as this one's", async () => {
    serve({ text: drafted });
    const { user } = open();
    await waitFor(async () => expect(await title()).toHaveValue("Drafted"));
    await user.type(await title(), "!");
    typeInDescription(" mine");
    serve({ plan: { head_sha: "def" }, text: drafted });
    checkoutMoved({ head_sha: "def" });
    await user.click(await screen.findByRole("button", { name: "Draft again" }));
    expect(await screen.findByRole("button", { name: "Use the AI's text" })).toBeInTheDocument();
    expect(await title()).toHaveValue("Drafted!");
    expect(draftedFor).toHaveLength(2);
  });

  it("claims no AI text once there is nothing left to propose", async () => {
    serve({ text: drafted });
    open();
    expect(await screen.findByText(/^Written by AI/)).toBeInTheDocument();
    serve({ plan: { head_sha: "def", commit_count: 0 } });
    checkoutMoved({ head_sha: "def" });
    expect(
      await screen.findByText(/no commit that main does not already have/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Written by AI/)).not.toBeInTheDocument();
  });

  it("asks the model nothing more once the pull request is created", async () => {
    serve({ text: drafted });
    const { user, onOpenChange } = open();
    await waitFor(async () => expect(await title()).toHaveValue("Drafted"));
    await user.type(await title(), "!");
    typeInDescription(" mine");
    await user.click(createButton());
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(draftedFor).toHaveLength(1);
  });

  it("does not say a text is from the commits when the user wrote it", async () => {
    let answer: (response: Response) => void = () => {};
    serve({ text: () => new Promise<Response>((resolve) => (answer = resolve)) });
    const { user } = open();
    await user.type(await title(), "!");
    typeInDescription(" mine");
    await waitFor(() => expect(draftedFor).toHaveLength(1));
    answer(refusal("PR_TEXT_EMPTY", "unusable", 502));
    expect(await screen.findByText("The model's answer could not be used.")).toBeInTheDocument();
  });

  it("does not take another branch's pull request for this one's", async () => {
    serve({ forge: { existing_pr: { ...pr, source_branch: "feature/other" } } });
    open();
    expect(await title()).toHaveValue("feat: from commits");
    serve({ forge: { existing_pr: { ...pr, number: 13, source_branch: "feature/other" } } });
    checkoutMoved({ current_branch: "feature/other" });
    expect(await screen.findByText("This branch already has pull request #13")).toBeInTheDocument();
  });

  it("shows the pull request in a form opened again while it was being created", async () => {
    let answer: (response: Response) => void = () => {};
    serve({ text: drafted, create: () => new Promise<Response>((resolve) => (answer = resolve)) });
    const { user, rerender } = open();
    await title();
    await user.click(createButton());
    await waitFor(() => expect(created).toHaveLength(1));
    const handlers = { onPush: vi.fn(), onCommit: vi.fn(), onOpenChange: vi.fn() };
    // Another key: the dialog closed, then opened over the same cache.
    rerender(
      <CreatePullRequestDialog key="again" featureId={42} pushActivity={null} {...handlers} />,
    );
    expect(await screen.findByText("Creating…")).toBeInTheDocument();
    answer(HttpResponse.json({ pr, already_existed: false, draft_ignored: false }));
    expect(await screen.findByText("This branch already has pull request #12")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Title" })).not.toBeInTheDocument();
  });

  it.each([
    [{ target_branch: "feature/work" }, /is on feature\/work itself/],
    [{ target_branch: "gone" }, /gone is not on the remote/],
    [{ commit_count: 0 }, /no commit that main does not already have/],
  ])("explains why %o cannot be proposed, without drafting", async (patch, text) => {
    serve({ plan: patch });
    open();
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(createButton()).toBeDisabled();
    expect(draftedFor).toEqual([]);
  });

  it("shows the existing pull request instead of a second form", async () => {
    serve({ forge: { existing_pr: pr } });
    const { user } = open();
    expect(await screen.findByText("This branch already has pull request #12")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Title" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^View/ }));
    expect(mocks.openExternal).toHaveBeenCalledWith(pr.url, expect.any(String));
  });

  it("points to the existing one when the creation found it", async () => {
    serve({
      text: drafted,
      create: () => HttpResponse.json({ pr, already_existed: true, draft_ignored: false }),
    });
    const { user } = open();
    await title();
    await user.click(createButton());
    await waitFor(() =>
      expect(mocks.warning).toHaveBeenCalledWith(
        "This branch already has pull request #12",
        expect.anything(),
      ),
    );
  });

  it("keeps the browser page at hand when the forge is not connected", async () => {
    serve({ forge: { setup_required: true, error: "No token for github.test" } });
    const { user } = open();
    expect(await screen.findByText("No token for github.test")).toBeInTheDocument();
    expect(createButton()).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Open in browser" }));
    expect(mocks.openExternal).toHaveBeenCalledWith(plan.compare_url, expect.any(String));
    await user.click(screen.getByRole("button", { name: "Connect a provider" }));
    expect(mocks.navigate).toHaveBeenCalled();
  });

  it.each([
    [
      { cross_repository: true, repository: "up/stream" },
      /opens in up\/stream\. The text is written against main in your fork/,
    ],
    [{ fork_parent: "up/stream" }, /To propose to up\/stream, use the browser/],
  ])("says where a fork's pull request goes: %o", async (patch, text) => {
    serve({ text: drafted, forge: patch });
    open();
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it("says why the branch cannot be read, and reads it again", async () => {
    serve({});
    server.use(
      http.get(`${API_BASE_URL}/api/git/pr/creation`, () => refusal("PR_NO_BRANCH", "No branch")),
    );
    const { user } = open();
    expect(await screen.findByRole("alert")).toHaveTextContent("No branch");
    serve({ text: drafted });
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await title()).toBeInTheDocument();
  });
});
