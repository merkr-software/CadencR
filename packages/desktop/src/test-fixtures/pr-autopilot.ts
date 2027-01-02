import type { PrAutopilot } from "@/api/generated";

/** An agent looking after pull request 42 of conversation 1, with nothing to do. */
export function prAutopilot(overrides: Partial<PrAutopilot> = {}): PrAutopilot {
  return {
    feature_id: 1,
    pr_number: 42,
    branch: "feature/retry",
    state: "watching",
    reason: "checks_running",
    detail: null,
    attempts: 0,
    max_attempts: 3,
    ...overrides,
  };
}
