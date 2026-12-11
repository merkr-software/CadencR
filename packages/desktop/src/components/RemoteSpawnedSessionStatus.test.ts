import { describe, expect, it } from "vitest";
import type { RemoteFollow } from "@/api/generated";
import { uiI18n, type UiTranslator } from "@/lib/i18n/ui";
import { remoteCardStatus, remoteStatusLabel } from "./RemoteSpawnedSessionStatus";

const t: UiTranslator = uiI18n.getFixedT("en-US", "ui");

function follow(state: string): RemoteFollow {
  return {
    node_id: "node-b",
    session_uuid: "s-1",
    state,
    pending_gates: state === "waiting" ? ["req-1"] : [],
    follow_gates: true,
    follow_completion: true,
    updated_at: "2026-12-11T10:00:00Z",
  };
}

const idle = { follow: null, isLoading: false, isError: false };

describe("remoteCardStatus", () => {
  it("shows no live state for a spawn this machine does not follow", () => {
    expect(remoteCardStatus(false, { ...idle, follow: follow("running") })).toEqual({
      kind: "unfollowed",
    });
    expect(remoteStatusLabel({ kind: "unfollowed" }, t)).toBeNull();
  });

  it("says it is loading, then unavailable when the follow is missing", () => {
    expect(remoteCardStatus(true, { ...idle, isLoading: true })).toEqual({ kind: "loading" });
    expect(remoteCardStatus(true, idle)).toEqual({ kind: "unavailable" });
  });

  it.each([
    ["running", "Running"],
    ["waiting", "Waiting for an answer"],
    ["done", "Done"],
    ["failed", "Failed"],
    ["gone", "Archived or deleted there"],
  ])("labels a followed session that is %s", (state, label) => {
    const status = remoteCardStatus(true, { ...idle, follow: follow(state) });
    expect(status.kind).toBe("followed");
    expect(remoteStatusLabel(status, t)).toBe(label);
  });
});
