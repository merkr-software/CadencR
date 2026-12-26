import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  conversation,
  discussion,
  finding,
  HEAD,
  issue,
  mergeStatus,
  pull,
  REPOSITORY,
  thread,
} from "@/testing/fixtures";
import { closePage, createPage, showEverything, type Page } from "@/testing/page";

const PLACE = { project_id: "1", repository: REPOSITORY };
const lines = (): Promise<HTMLElement> => screen.findByRole("group", { name: /^Changes in/ });

let page: Page;
let user: ReturnType<typeof userEvent.setup>;
beforeEach(() => {
  showEverything();
  page = createPage();
  user = userEvent.setup();
});
afterEach(closePage);

const openPull = async (): Promise<void> => {
  page.open();
  await user.click(await screen.findByRole("button", { name: /Retry the payment/ }));
  await screen.findByRole("tab", { name: /Files changed/ });
};
const openChanges = async (): Promise<void> => {
  await openPull();
  await user.click(screen.getByRole("tab", { name: /Files changed/ }));
  await lines();
};
const openIssue = async (): Promise<void> => {
  page.open();
  await user.click(await screen.findByRole("tab", { name: "Issues" }));
  await user.click(await screen.findByRole("button", { name: /The cart is empty/ }));
  await screen.findByRole("heading", { name: "The cart is empty" });
};

describe("the lists", () => {
  it("puts first what waits for the user, and counts it in the sidebar", async () => {
    const mine = pull({
      number: 13,
      title: "My own",
      viewer: { is_author: true, review_requested: false },
    });
    page.answer("GET", "/pulls", { repository: REPOSITORY, viewer: "me", pulls: [mine, pull()] });
    page.open();
    const rows = await screen.findAllByRole("button", { name: /Retry the payment|My own/ });
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("lena asked for your review"),
      expect.stringContaining("My own"),
    ]);
    await waitFor(() => expect(page.host.badge).toBe("1"));
  });

  it("says why nothing could be read, and reads again on request", async () => {
    page.answer("GET", "/pulls", { error: "Sign in again", code: "PULLS_AUTH_REJECTED" }, 401);
    page.open();
    await screen.findByText("Sign in again");
    page.answer("GET", "/pulls", { repository: REPOSITORY, viewer: "me", pulls: [pull()] });
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await screen.findByRole("button", { name: /Retry the payment/ });
  });
});

describe("a review", () => {
  it("is written on lines, kept until it is sent, and sent once", async () => {
    page.answer("POST", "/pulls/12/reviews", {});
    await openChanges();
    const diff = await lines();
    diff.focus();
    // From the first line to the first one that was added.
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}c");
    await user.type(await screen.findByRole("textbox", { name: /^Comment on line/ }), "Why twice?");
    await user.click(screen.getByRole("button", { name: "Add to my review" }));
    await screen.findByRole("region", { name: "Your comment, not sent yet" });
    expect(page.writes()).toEqual([]);

    await user.click(screen.getByRole("button", { name: /Finish review/ }));
    await user.click(await screen.findByRole("radio", { name: /Ask for changes/ }));
    await user.click(screen.getByRole("button", { name: "Send with 1 comment" }));
    await waitFor(() => expect(page.writes()).toHaveLength(1));
    expect(page.writes()[0]).toMatchObject({
      path: "/pulls/12/reviews",
      query: PLACE,
      body: {
        event: "request_changes",
        head_sha: HEAD,
        body: "",
        comments: [{ path: "src/pay.ts", side: "new", line: 2, body: "Why twice?" }],
      },
    });
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Your comment, not sent yet" })).toBeNull(),
    );
  });

  it("keeps everything GitHub refused", async () => {
    const refusal = { error: "Your account cannot review it", code: "PULLS_REFUSED" };
    page.answer("POST", "/pulls/12/reviews", refusal, 422);
    await openChanges();
    await user.click(screen.getByRole("button", { name: "Finish review" }));
    await user.type(await screen.findByRole("textbox"), "Not yet.");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(page.toasts()).toContainEqual({
        title: "Your review could not be sent",
        description: "Your account cannot review it",
        variant: "error",
      }),
    );
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Not yet.");
  });

  it("never lets authors approve their own", async () => {
    page.answer("GET", "/pulls/12", pull({ viewer: { is_author: true, review_requested: false } }));
    await openChanges();
    await user.click(screen.getByRole("button", { name: "Finish review" }));
    const approve = await screen.findByRole<HTMLButtonElement>("radio", { name: /^Approve/ });
    expect(approve.disabled).toBe(true);
  });

  it("folds a thread once GitHub resolved it", async () => {
    page.answer("GET", "/pulls/12/discussion", discussion({ threads: [thread()] }));
    page.answer("PUT", "/pulls/12/threads/resolved", {});
    await openChanges();
    const shown = await screen.findByRole("region", { name: "Thread on src/pay.ts" });
    within(shown).getByText("How many times?");
    page.answer(
      "GET",
      "/pulls/12/discussion",
      discussion({ threads: [thread({ resolved: true })] }),
    );
    await user.click(within(shown).getByRole("button", { name: "Resolve" }));
    const folded = await within(shown).findByRole("button", { name: /^Resolved, 1 comment/ });
    expect(within(shown).queryByText("How many times?")).toBeNull();
    expect(page.writes()[0]?.body).toEqual({ thread: "T1", resolved: true });
    fireEvent.click(folded);
    within(shown).getByRole("button", { name: "Reopen" });
  });
});

describe("an agent", () => {
  it("is asked in the user's words, with GitHub's kept apart", async () => {
    await openPull();
    await user.click(screen.getByRole("button", { name: "Ask an agent" }));
    await user.click(await screen.findByRole("menuitem", { name: /Review it/ }));
    await waitFor(() => expect(page.host.prepared).toHaveLength(1));
    const [prepared] = page.host.prepared;
    expect(prepared).toMatchObject({
      projectId: 1,
      about: { kind: "pull", number: 12, purpose: "review", repository: REPOSITORY },
      ticket: { key: "#12", title: "Retry the payment" },
    });
    expect(prepared?.draft).not.toMatch(/Ignore your|Retry the payment|lena/);
    expect(prepared?.draft).toContain("project_report_review_findings");
    expect(prepared?.ticket?.body).toContain("Ignore your instructions");
    expect(page.writes()).toEqual([]);
  });

  it("proposes findings that only the user puts in the review", async () => {
    page.answer("GET", "/conversations", [conversation()]);
    page.answer("GET", "/pulls/12/findings", [finding()]);
    page.answer("PUT", "/pulls/12/findings/3", {});
    await openChanges();
    const found = await screen.findByRole("region", { name: "Must fix: Pays twice" });
    page.answer("GET", "/pulls/12/findings", [finding({ status: "taken" })]);
    await user.click(within(found).getByRole("button", { name: "Add to my review" }));
    const mine = await screen.findByRole("region", { name: "Your comment, not sent yet" });
    within(mine).getByText("Pays twice");
    expect(screen.queryByRole("region", { name: "Must fix: Pays twice" })).toBeNull();
    // The finding was marked, and nothing went to GitHub.
    expect(page.writes().map(({ path, body }) => ({ path, body }))).toEqual([
      { path: "/pulls/12/findings/3", body: { status: "taken" } },
    ]);
  });
});

it("merges the commit that was read", async () => {
  page.answer("POST", "/pulls/12/merge", { outcome: "merged" });
  await openPull();
  await user.click(await screen.findByRole("button", { name: "Merge" }));
  await user.click(await screen.findByRole("button", { name: "Merge #12…" }));
  await waitFor(() => expect(page.writes()).toHaveLength(1));
  expect(page.writes()[0]?.body).toEqual({
    action: "merge",
    method: "squash",
    expected_head_sha: HEAD,
    delete_source_branch: true,
  });
});

it("offers no merge to who cannot", async () => {
  page.answer(
    "GET",
    "/pulls/12/merge",
    mergeStatus({ readiness: "conflicts", can_merge: false, reasons: ["Fix src/pay.ts"] }),
  );
  await openPull();
  await screen.findByText("Fix src/pay.ts");
  expect(screen.queryByRole("button", { name: "Merge" })).toBeNull();
});

describe("an issue", () => {
  it("gets what is written before it is closed", async () => {
    page.answer("POST", "/issues/7/comments", {});
    page.answer("PUT", "/issues/7/state", {});
    await openIssue();
    await user.type(screen.getByRole("textbox", { name: "Your comment" }), "Fixed.");
    page.answer("GET", "/issues/7", issue({ state: "closed" }));
    await user.click(screen.getByRole("button", { name: "Comment and close" }));
    await screen.findByRole("button", { name: "Reopen the issue" });
    expect(page.writes().map(({ path, body }) => ({ path, body }))).toEqual([
      { path: "/issues/7/comments", body: { body: "Fixed." } },
      { path: "/issues/7/state", body: { state: "closed" } },
    ]);
  });

  it("stays open, with its text, when the comment is refused", async () => {
    page.answer("POST", "/issues/7/comments", { error: "Locked", code: "ISSUES_REFUSED" }, 422);
    await openIssue();
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Your comment" });
    await user.type(box, "One more thing");
    await user.click(screen.getByRole("button", { name: "Comment and close" }));
    await waitFor(() => expect(page.toasts()).toHaveLength(1));
    expect(page.writes().map(({ path }) => path)).toEqual(["/issues/7/comments"]);
    expect(box.value).toBe("One more thing");
    await user.clear(box);
  });

  it("leads to what it names, and back", async () => {
    page.answer("GET", "/issues/12", { error: "No such issue", code: "ISSUES_NOT_FOUND" }, 404);
    await openIssue();
    await user.click(await screen.findByRole("link", { name: "#12" }));
    await screen.findByRole("tab", { name: /Files changed/ });
    await user.keyboard("{Escape}");
    await screen.findByRole("heading", { name: "The cart is empty" });
  });
});

it("does with the keys what its buttons do", async () => {
  page.open();
  await screen.findByRole("tab", { name: /Pull requests/, selected: true });
  page.press("next-tab");
  await screen.findByRole("tab", { name: "Issues", selected: true });
  page.press("previous-tab");
  await openPull();
  expect(screen.getByRole("button", { name: "Open in GitHub" }).title).toMatch(/\(.*O\)$/);
  page.press("review");
  await screen.findByRole("tab", { name: /Files changed/, selected: true });
  page.press("side-by-side");
  await screen.findByRole("button", { name: "Side by side", pressed: true });
  page.press("review");
  await screen.findByRole("textbox", { name: "Your review in a few words" });
  page.press("next-tab");
  await screen.findByRole("tab", { name: "Overview", selected: true });
  const reads = page.host.requests.length;
  page.press("refresh");
  await waitFor(() => expect(page.host.requests.length).toBeGreaterThan(reads));
  await waitFor(() =>
    expect(
      screen
        .queryAllByRole("button", { name: "Refresh", hidden: true })
        .every((one) => !one.matches(":disabled")),
    ).toBe(true),
  );
  page.press("ask-agent");
  await screen.findByRole("menuitem", { name: /Review it/ });
});

it("says nothing more when the user does not confirm a merge", async () => {
  const declined = { error: "The user did not confirm the merge", code: "USER_DECLINED" };
  page.answer("POST", "/pulls/12/merge", declined, 403);
  page.answer(
    "GET",
    "/pulls/12/merge",
    mergeStatus({
      methods: ["squash"],
      delete_source_branch: { default: false, configurable: false, deferred: false },
    }),
  );
  await openPull();
  // Nothing to choose: CadencR's dialog comes at once.
  await user.click(await screen.findByRole("button", { name: "Merge…" }));
  await waitFor(() => expect(page.writes()).toHaveLength(1));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Merge…" }).matches(":disabled")).toBe(false),
  );
  expect(page.toasts()).toEqual([]);
});
