import { describe, expect, it } from "vitest";
import type { QueuedLaunch } from "@/api/generated";
import {
  canCancelLaunch,
  DELIVERED_GRACE_MS,
  launchTitle,
  nextDeliveredExpiry,
  pendingLaunchRows,
} from "./pending-launches";

const NOW = Date.parse("2026-12-12T10:00:00Z");

function launch(overrides: Partial<QueuedLaunch>): QueuedLaunch {
  return {
    uuid: "u",
    target_node_id: "node-b",
    target_name: "devbox",
    project_id: 1,
    origin_identity: "github.com/acme/app",
    prompt: "Fix the build",
    attachment_count: 0,
    state: "waiting",
    attempts: 0,
    sent: false,
    requested_by_kind: "device",
    requested_by: "d",
    created_at: "2026-12-12T09:00:00Z",
    updated_at: "2026-12-12T09:59:00Z",
    ...overrides,
  };
}

describe("pendingLaunchRows", () => {
  it("shows the project's open launches oldest first", () => {
    const rows = pendingLaunchRows(
      [
        launch({ uuid: "b", state: "failed", created_at: "2026-12-12T09:30:00Z" }),
        launch({ uuid: "a", state: "waiting" }),
        launch({ uuid: "c", state: "delivering", created_at: "2026-12-12T09:40:00Z" }),
        launch({ uuid: "other", project_id: 2 }),
        launch({ uuid: "x", state: "cancelled" }),
        launch({ uuid: "y", state: "skipped" }),
      ],
      1,
      new Set(),
      NOW,
    );
    expect(rows.map((row) => row.uuid)).toEqual(["a", "b", "c"]);
  });

  it("keeps a delivered launch until its conversation shows among the remote rows", () => {
    const delivered = launch({ state: "delivered", delivered_conversation_uuid: "conv" });
    expect(pendingLaunchRows([delivered], 1, new Set(), NOW)).toHaveLength(1);
    expect(pendingLaunchRows([delivered], 1, new Set(["conv"]), NOW)).toHaveLength(0);
    const stale = NOW + DELIVERED_GRACE_MS;
    expect(pendingLaunchRows([delivered], 1, new Set(), stale)).toHaveLength(0);
  });
});

describe("canCancelLaunch", () => {
  it("cancels until something left for the machine, and failed launches", () => {
    expect(canCancelLaunch({ state: "waiting", sent: false })).toBe(true);
    expect(canCancelLaunch({ state: "delivering", sent: false })).toBe(true);
    expect(canCancelLaunch({ state: "delivering", sent: true })).toBe(false);
    expect(canCancelLaunch({ state: "failed", sent: true })).toBe(true);
    expect(canCancelLaunch({ state: "delivered", sent: true })).toBe(false);
  });
});

describe("launchTitle", () => {
  it("is the title, else the prompt's first non-empty line", () => {
    expect(launchTitle({ title: "Release", prompt: "x" })).toBe("Release");
    expect(launchTitle({ title: null, prompt: "\n  Fix it\nthen ship" })).toBe("Fix it");
  });
});

describe("nextDeliveredExpiry", () => {
  it("is the earliest delivered launch still standing in", () => {
    const launches = [
      launch({ uuid: "late", state: "delivered", updated_at: "2026-12-12T09:59:00Z" }),
      launch({ uuid: "early", state: "delivered", updated_at: "2026-12-12T09:55:00Z" }),
      launch({ uuid: "gone", state: "delivered", updated_at: "2026-12-12T09:00:00Z" }),
      launch({ uuid: "waiting", updated_at: "2026-12-12T09:50:00Z" }),
    ];
    expect(nextDeliveredExpiry(launches, NOW)).toBe(
      Date.parse("2026-12-12T09:55:00Z") + DELIVERED_GRACE_MS,
    );
  });

  it("is null when no delivered launch stands in", () => {
    expect(nextDeliveredExpiry([launch({})], NOW)).toBeNull();
    expect(nextDeliveredExpiry(undefined, NOW)).toBeNull();
  });
});
