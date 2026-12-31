import type { BranchPr, CiCheck, CiState, PrStatusSnapshot, PrSummary } from "@/api/generated";

export function prSummary(overrides: Partial<PrSummary> = {}): PrSummary {
  return {
    author: { username: "ada" },
    body_markdown: "",
    head_sha: "abc123",
    number: 42,
    pr_label: "Pull request",
    review_state: "none",
    source_branch: "feature/retry",
    state: "open",
    target_branch: "main",
    title: "Retry failed cards",
    updated_at: "2026-10-01T00:00:00Z",
    url: "https://forge.test/pr/42",
    ...overrides,
  };
}

/** Checks by name; the rollup is the worst of them. */
export function checks(states: Record<string, CiState>): { state: CiState; checks: CiCheck[] } {
  const all = Object.values(states);
  const state = (["failing", "running", "passing"] as const).find((one) => all.includes(one));
  return {
    state: state ?? "none",
    checks: Object.entries(states).map(([name, of]) => ({ name, state: of })),
  };
}

export function prSnapshot(overrides: Partial<PrStatusSnapshot> = {}): PrStatusSnapshot {
  return {
    feature_id: 1,
    fetched_at: 1,
    setup_required: false,
    error: null,
    ci: null,
    pr: prSummary(),
    ...overrides,
  };
}

/** Another branch of the conversation, and its pull request. */
export function branchPr(pr: Partial<PrSummary>, rest: Partial<BranchPr> = {}): BranchPr {
  const summary = prSummary(pr);
  return { branch: summary.source_branch, pr: summary, ...rest };
}
