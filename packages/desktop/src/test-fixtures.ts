/**
 * Mock data factories for renderer tests.
 * Each factory returns realistic API data.
 */

import type { CustomAction, Feature, GitStatusSnapshot } from "./api/generated";

// ---------------------------------------------------------------------------
// Feature
// ---------------------------------------------------------------------------

let _featureId = 1;

export function createMockApiFeature(overrides: Partial<Feature> = {}): Feature {
  const id = overrides.id ?? _featureId++;
  return {
    id,
    project_id: 1,
    title: `Test Feature ${id}`,
    type: "ws-session",
    created_at: "2024-01-01T00:00:00.000Z",
    model_session: null,
    uuid: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    status: "active",
    is_pinned: false,
    ...overrides,
  };
}

export function createMockGitStatus(overrides: Partial<GitStatusSnapshot> = {}): GitStatusSnapshot {
  return {
    feature_id: 1,
    current_branch: "main",
    target_branch: "main",
    uncommitted_count: 0,
    staged_count: 0,
    unstaged_count: 0,
    untracked_count: 0,
    ahead_of_remote: 0,
    behind_remote: 0,
    ahead_of_target: 0,
    has_remote: false,
    host: null,
    compare_url: null,
    action_label: null,
    shared_with: [],
    computed_at: 1_700_000_000_000,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Custom action
// ---------------------------------------------------------------------------

/** A project action that never ran, named after its id. */
export function createMockCustomAction(
  id: number,
  overrides: Partial<CustomAction> = {},
): CustomAction {
  return {
    id,
    name: `Action ${id}`,
    command: "true",
    created_at: "",
    updated_at: "",
    position: id,
    scope: "project",
    project_id: 1,
    run_in_terminal: false,
    variable_names: [],
    last_run: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Reset helpers (call in beforeEach to reset auto-increment counters)
// ---------------------------------------------------------------------------

export function resetMockIds() {
  _featureId = 1;
}
