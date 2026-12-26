import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CadencrError } from "@cadencr/tab-sdk";
import { jsonResponse } from "@cadencr/tab-sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { file, finding, HEAD, pull } from "@/testing/fixtures";
import { closePage, createPage, showEverything, type Page } from "@/testing/page";

const PUSHED = "c".repeat(40);
/** The same change, two lines lower. */
const LATER = {
  ...file,
  patch: "@@ -1,3 +1,6 @@\n+// One.\n+// Two.\n start();\n-pay();\n+retry(pay);\n+log();\n end();",
};
const SELF = "/api/plugin-tabs/self";

let page: Page;
let user: ReturnType<typeof userEvent.setup>;
beforeEach(() => {
  showEverything();
  page = createPage();
  user = userEvent.setup();
});
afterEach(closePage);

const lines = (): Promise<HTMLElement> => screen.findByRole("group", { name: /^Changes in/ });
const openPull = async (): Promise<void> => {
  await user.click(await screen.findByRole("button", { name: /Retry the payment/ }));
  await screen.findByRole("tab", { name: /Files changed/ });
};
const openChanges = async (): Promise<void> => {
  page.open();
  await openPull();
  await user.click(screen.getByRole("tab", { name: /Files changed/ }));
  await lines();
};
const commentOnAdded = async (text: string): Promise<void> => {
  (await lines()).focus();
  await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}c");
  await user.type(await screen.findByRole("textbox", { name: /^Comment on line/ }), text);
  await user.click(screen.getByRole("button", { name: "Add to my review" }));
};
/** The page reads the pull request again after a write: that is when a push shows. */
const push = async (): Promise<void> => {
  page.answer("GET", "/pulls/12", pull({ head_sha: PUSHED }));
  page.answer("GET", "/pulls/12/files", { files: [LATER] });
  page.answer("POST", "/pulls/12/comments", {});
  await user.click(screen.getByRole("tab", { name: "Overview" }));
  await user.type(screen.getByRole("textbox", { name: "Your comment" }), "Hello");
  await user.click(screen.getByRole("button", { name: "Comment" }));
  await screen.findByText(/New commits were pushed/);
};
const reviews = () => page.writes().filter(({ path }) => path.endsWith("/reviews"));

describe("new commits", () => {
  it("are not approved by who read the ones before", async () => {
    page.answer("POST", "/pulls/12/reviews", {});
    await openChanges();
    await user.click(screen.getByRole("button", { name: "Finish review" }));
    await user.type(await screen.findByRole("textbox"), "Good.");
    await user.keyboard("{Escape}");
    await push();
    await user.click(screen.getByRole("button", { name: "Finish review" }));
    await user.click(await screen.findByRole("radio", { name: /^Approve/ }));
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(reviews()).toHaveLength(1));
    expect(reviews()[0]?.body).toMatchObject({ event: "approve", head_sha: HEAD });
  });

  it("take the comments along, and the decision again", async () => {
    page.answer("POST", "/pulls/12/reviews", {});
    await openChanges();
    await commentOnAdded("Why twice?");
    await user.click(screen.getByRole("button", { name: /Finish review/ }));
    await user.click(await screen.findByRole("radio", { name: /^Approve/ }));
    await user.keyboard("{Escape}");
    await push();
    await user.click(screen.getByRole("button", { name: "Show them" }));
    await lines();
    await user.click(screen.getByRole("button", { name: /Finish review/ }));
    const comment = await screen.findByRole("radio", { name: /^Only comment/ });
    expect(comment.getAttribute("aria-checked")).toBe("true");
    await user.click(screen.getByRole("button", { name: "Send with 1 comment" }));
    await waitFor(() => expect(reviews()).toHaveLength(1));
    expect(reviews()[0]?.body).toMatchObject({
      head_sha: PUSHED,
      comments: [{ path: "src/pay.ts", line: 4, body: "Why twice?" }],
    });
  });

  it("wait to be asked for when the page is refreshed", async () => {
    await openChanges();
    page.host.route("GET", `${SELF}/pulls/12/files`, () =>
      jsonResponse(409, { error: "new commits were pushed", code: "PULLS_HEAD_CHANGED" }),
    );
    page.answer("GET", "/pulls/12", pull({ head_sha: PUSHED }));
    page.press("refresh");
    await screen.findByRole("button", { name: "Show them" });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(page.toasts()).toEqual([]);
  });

  it("show at once when GitHub had them before the page did", async () => {
    let asked = 0;
    page.host.route("GET", `${SELF}/pulls/12/files`, ({ query }) => {
      asked += 1;
      page.answer("GET", "/pulls/12", pull({ head_sha: PUSHED }));
      return query?.head === PUSHED
        ? jsonResponse(200, { files: [LATER] })
        : jsonResponse(409, { error: "new commits were pushed", code: "PULLS_HEAD_CHANGED" });
    });
    await openChanges();
    const view = await lines();
    // The lines are in a tree of their own, out of the page's styles.
    const drawn = (): string =>
      view.querySelector("diffs-container")?.shadowRoot?.textContent ?? "";
    await waitFor(() => expect(drawn()).toContain("// Two."));
    expect(asked).toBe(2);
  });
});

describe("what an agent found", () => {
  it("is taken on the lines it is about, wherever they went", async () => {
    page.answer("GET", "/pulls/12/files", { files: [LATER] });
    page.answer("GET", "/pulls/12/findings", [finding({ head_sha: PUSHED })]);
    page.answer("GET", "/pulls/12/file", { text: "start();\nretry(pay);\nlog();\nend();\n" });
    page.answer("PUT", "/pulls/12/findings/3", {});
    page.answer("POST", "/pulls/12/reviews", {});
    await openChanges();
    const found = await screen.findByRole("region", { name: "Must fix: Pays twice" });
    const take = within(found).getByRole<HTMLButtonElement>("button", { name: "Add to my review" });
    await waitFor(() => expect(take.disabled).toBe(false));
    await user.click(take);
    await screen.findByRole("region", { name: "Your comment, not sent yet" });
    await user.click(screen.getByRole("button", { name: /Finish review/ }));
    await user.click(await screen.findByRole("button", { name: "Send with 1 comment" }));
    await waitFor(() => expect(reviews()).toHaveLength(1));
    expect(reviews()[0]?.body).toMatchObject({ head_sha: HEAD, comments: [{ line: 4 }] });
  });

  it("can be settled in a file the pull request does not change", async () => {
    page.answer("GET", "/pulls/12/findings", [finding({ path: "src/caller.ts", line: 40 })]);
    page.answer("PUT", "/pulls/12/findings/3", {});
    await openChanges();
    const others = await screen.findByRole("region", { name: "Other files" });
    within(others).getByText("Agent, line 40");
    page.answer("GET", "/pulls/12/findings", [finding({ status: "dismissed" })]);
    await user.click(within(others).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Other files" })).toBeNull());
  });
});

describe("a draft", () => {
  it("is not sent twice by who left and came back", async () => {
    let answer = (): void => undefined;
    page.host.route(
      "POST",
      `${SELF}/pulls/12/reviews`,
      () =>
        new Promise((resolve) => {
          answer = () => resolve(jsonResponse(200, {}));
        }),
    );
    await openChanges();
    await commentOnAdded("Why twice?");
    await user.click(screen.getByRole("button", { name: /Finish review/ }));
    await user.click(await screen.findByRole("button", { name: "Send with 1 comment" }));
    await waitFor(() => expect(reviews()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Back to the list", hidden: true }));
    await openPull();
    await user.click(screen.getByRole("button", { name: /Finish review/ }));
    const sending = await screen.findByRole<HTMLButtonElement>("button", { name: "Sending…" });
    expect(sending.disabled).toBe(true);
    answer();
    await screen.findByRole("button", { name: "Review changes" });
    expect(reviews()).toHaveLength(1);
  });

  it("is never written over while it cannot be read", async () => {
    page.host.handle("storage.get", () => {
      throw new CadencrError("INTERNAL", "The disk is busy");
    });
    page.open();
    await openPull();
    await user.click(screen.getByRole("tab", { name: /Files changed/ }));
    await screen.findByText("The disk is busy");
    expect(screen.queryByRole("group", { name: /^Changes in/ })).toBeNull();
    const kept = page.host.requests.filter(
      ({ method, params }) =>
        method === "storage.set" && JSON.stringify(params).includes("review:"),
    );
    expect(kept).toEqual([]);
  });

  it("keeps its words when Escape is pressed", async () => {
    await openChanges();
    (await lines()).focus();
    await user.keyboard("{ArrowDown}c");
    const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: /^Comment on/ });
    await user.type(box, "Half a thought");
    await user.keyboard("{Escape}");
    expect(box.value).toBe("Half a thought");
    expect(document.activeElement).not.toBe(box);
    // The next one leaves the changes; coming back finds the box as it was.
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("tab", { name: /Files changed/ }));
    const again = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: /^Comment on/ });
    expect(again.value).toBe("Half a thought");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
  });
});

it("gives the keyboard back to the row it came from", async () => {
  page.open();
  await openPull();
  await user.keyboard("{Escape}");
  const row = await screen.findByRole("button", { name: /Retry the payment/ });
  await waitFor(() => expect(document.activeElement).toBe(row));
});
