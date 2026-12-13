import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { fireEvent, render, screen } from "@/test-utils";
import { API_BASE_URL, server } from "@/test/msw-server";
import { STRICT_MODE_STABLE_RESULT_TTL_MS } from "@/api/stable-read-requests";
import type { CiCheck, CiState, PrStatusSnapshot, ReviewState } from "@/api/generated";
import { PrStatusBand } from "./PrStatusBand";
import { reviewStateLabel } from "./PrStatusBandChecks";
import { renderWithQueries } from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";
import { mergeStatus, readyToMerge } from "@/test-fixtures/pr-merge-status";

describe("reviewStateLabel", () => {
  it("hides the provider's absence-of-review sentinel", () => {
    expect(reviewStateLabel("none")).toBeNull();
  });

  it("uses user-facing labels for actionable review states", () => {
    expect(reviewStateLabel("approved")).toBe("approved");
    expect(reviewStateLabel("changes_requested")).toBe("changes requested");
    expect(reviewStateLabel("pending")).toBe("review pending");
  });
});

function snapshot(
  ci: { state: CiState; checks: CiCheck[] } | null,
  reviewState: ReviewState = "none",
): PrStatusSnapshot {
  return {
    setup_required: false,
    feature_id: 3,
    fetched_at: 1,
    error: null,
    ci,
    pr: {
      author: { username: "reviewer", display_name: "Rae Viewer" },
      body_markdown: "",
      head_sha: "abc",
      number: 128,
      pr_label: "Pull request",
      review_state: reviewState,
      source_branch: "feature/x",
      state: "open",
      target_branch: "main",
      title: "Add a thing",
      updated_at: "2026-07-24T00:00:00Z",
      url: "https://example.test/pr/128",
    },
  };
}

function band(props: Partial<Parameters<typeof PrStatusBand>[0]> = {}) {
  return (
    <PrStatusBand
      status={snapshot({ state: "passing", checks: [{ name: "build", state: "passing" }] })}
      unresolvedCount={0}
      unresolvedFiltered={false}
      onToggleUnresolved={vi.fn()}
      onRefresh={vi.fn()}
      isRefreshing={false}
      {...props}
    />
  );
}

/** The checks fact is the one control in the band that discloses a list. */
function checksFact(): HTMLElement {
  const fact = screen.getAllByRole("button").find((button) => button.hasAttribute("aria-expanded"));
  if (!fact) throw new Error("no disclosure fact rendered");
  return fact;
}

it("loads merge readiness for the displayed proposal and checks again on a new head", async () => {
  const reads: Record<string, string>[] = [];
  let response = mergeStatus({ pr_number: 128, head_sha: "abc" });
  server.use(
    http.get(`${API_BASE_URL}/api/git/pr/merge-status`, ({ request }) => {
      reads.push(Object.fromEntries(new URL(request.url).searchParams));
      return HttpResponse.json(response);
    }),
  );
  const status = snapshot(null);
  const view = render(band({ status }));
  expect(screen.getByText("Checking merge status…")).toBeInTheDocument();
  expect(await screen.findByText("Ready to merge")).toBeInTheDocument();

  // The next push arrives after the development client's StrictMode cache expires.
  const clock = vi
    .spyOn(Date, "now")
    .mockReturnValue(Date.now() + STRICT_MODE_STABLE_RESULT_TTL_MS + 1);
  onTestFinished(() => clock.mockRestore());
  response = mergeStatus({ pr_number: 128, head_sha: "def", readiness: "blocked", actions: [] });
  view.rerender(band({ status: { ...status, pr: { ...status.pr!, head_sha: "def" } } }));
  expect(await screen.findByText("Not ready to merge")).toBeInTheDocument();
  const proposal = { feature_id: "3", pr_number: "128" };
  expect(reads).toEqual([proposal, proposal]);
});

describe("PrStatusBand", () => {
  const render = renderWithQueries(readyToMerge(3, 128));
  beforeEach(rejectApiRequests);

  it("answers 'is it green?' without opening anything", () => {
    render(band());

    expect(checksFact()).toHaveTextContent("1 check passing");
  });

  it("keeps a passing run folded — the summary is already the answer", () => {
    render(band());

    expect(checksFact()).toHaveAttribute("aria-expanded", "false");
  });

  it("opens a failing run, because the summary never names the broken job", () => {
    render(
      band({
        status: snapshot({
          state: "failing",
          checks: [
            { name: "build", state: "passing" },
            { name: "e2e", state: "failing" },
          ],
        }),
      }),
    );

    expect(checksFact()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("e2e")).toBeVisible();
  });

  it("lets the developer overrule that default in either direction", () => {
    render(
      band({ status: snapshot({ state: "failing", checks: [{ name: "e2e", state: "failing" }] }) }),
    );

    fireEvent.click(checksFact());

    expect(checksFact()).toHaveAttribute("aria-expanded", "false");
  });

  it("routes the unresolved count to the filter it describes", () => {
    const onToggleUnresolved = vi.fn();
    render(band({ unresolvedCount: 3, onToggleUnresolved }));

    fireEvent.click(screen.getByRole("button", { name: /3 unresolved/ }));

    expect(onToggleUnresolved).toHaveBeenCalledOnce();
  });

  it("shows no checks fact at all when the forge reported none", () => {
    render(band({ status: snapshot({ state: "none", checks: [] }) }));

    expect(
      screen.getAllByRole("button").some((button) => button.hasAttribute("aria-expanded")),
    ).toBe(false);
  });

  it("counts the jobs in the state it names, not the whole run", () => {
    render(
      band({
        status: snapshot({
          state: "failing",
          checks: [
            { name: "lint", state: "passing" },
            { name: "build", state: "passing" },
            { name: "e2e", state: "failing" },
          ],
        }),
      }),
    );

    // "3 checks failing" for one broken job is the kind of copy that teaches
    // people to stop trusting the summary.
    expect(checksFact()).toHaveTextContent("1 of 3 failing");
  });

  it("says so plainly when nothing at all is reported", () => {
    render(band({ status: snapshot(null) }));

    expect(
      screen.getByText("Nothing reported yet — no checks, no reviews, no open threads."),
    ).toBeVisible();
  });

  it("states an actionable review verdict alongside the checks", () => {
    render(band({ status: snapshot({ state: "passing", checks: [] }, "changes_requested") }));

    expect(screen.getByText("changes requested")).toBeVisible();
  });

  it("marks the unresolved fact pressed while its filter is in force", () => {
    const { rerender } = render(band({ unresolvedCount: 2 }));

    expect(screen.getByRole("button", { name: /2 unresolved/ })).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    rerender(band({ unresolvedCount: 2, unresolvedFiltered: true }));

    expect(screen.getByRole("button", { name: /2 unresolved/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("names the branch pair on its own line, with the full pair as its title", () => {
    render(band());

    const branches = screen.getByTitle("feature/x → main");
    expect(branches).toHaveTextContent("feature/x");
    expect(branches).toHaveTextContent("main");
  });

  it("separates the identity facts by spacing, never by a glyph that can strand", () => {
    render(band());

    // A wrapped "· feature/…" read as a stray mark; the line has no dots left.
    const number = screen.getByText("#128");
    expect(number.parentElement).toHaveTextContent("Rae Viewer");
    expect(number.parentElement?.textContent).not.toContain("·");
  });

  it("orders the check list broken first, whatever order the forge sent", () => {
    render(
      band({
        status: snapshot({
          state: "failing",
          checks: [
            { name: "lint", state: "passing" },
            { name: "deploy", state: "running" },
            { name: "e2e", state: "failing" },
          ],
        }),
      }),
    );

    const names = ["e2e", "deploy", "lint"].map((name) => screen.getByTitle(name));
    expect(names[0].compareDocumentPosition(names[1])).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(names[1].compareDocumentPosition(names[2])).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("refreshes from the forge on demand", () => {
    const onRefresh = vi.fn();
    render(band({ onRefresh }));

    fireEvent.click(screen.getByRole("button", { name: "Refresh from the forge" }));

    expect(onRefresh).toHaveBeenCalledOnce();
  });
});
