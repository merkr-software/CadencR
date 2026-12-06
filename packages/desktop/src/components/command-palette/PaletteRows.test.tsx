import { describe, expect, it, vi } from "vitest";
import { Command as CommandPrimitive } from "cmdk";
import { createTestQueryClient, render, screen } from "@/test-utils";
import {
  getGetProjectSettingsQueryKey,
  type ConversationIndexEntry,
  type MessageSearchHit,
} from "@/api/generated";
import type { PaletteEntry } from "@/lib/command-palette/palette-types";
import { PaletteRow } from "./PaletteRows";

// UTC, shown in local time: 10:00 is November 20 from UTC-10 to UTC+13.
const COMPACTED_AT = "2026-11-20 10:00:00";
const COMPACTED_LABEL = "Compacted on November 20, 2026: images and large tool outputs removed";

function conversation(contentCompactedAt: string | null): ConversationIndexEntry {
  return {
    id: 7,
    project_id: 1,
    title: "Old conversation",
    status: "active",
    is_pinned: false,
    created_at: "2026-09-01 10:00:00",
    last_activity_at: "2026-09-02 10:00:00",
    content_compacted_at: contentCompactedAt,
  };
}

function hit(contentCompactedAt: string | null): MessageSearchHit {
  return {
    message_id: 3,
    feature_id: 7,
    project_id: 1,
    feature_title: "Old conversation",
    feature_status: "archived",
    created_at: "2026-09-02 10:00:00",
    role: "assistant",
    snippet: "the <mark>screenshot</mark> shows",
    feature_content_compacted_at: contentCompactedAt,
  };
}

function renderRow(entry: PaletteEntry): void {
  const queryClient = createTestQueryClient();
  // The project badge reads the project's settings; none here, and no request.
  queryClient.setQueryDefaults(getGetProjectSettingsQueryKey(1), { staleTime: Infinity });
  queryClient.setQueryData(getGetProjectSettingsQueryKey(1), []);
  render(
    <CommandPrimitive shouldFilter={false}>
      <CommandPrimitive.List>
        <PaletteRow entry={entry} projectName="Cadencr" now={Date.now()} onPick={vi.fn()} />
      </CommandPrimitive.List>
    </CommandPrimitive>,
    { queryClient },
  );
}

describe("PaletteRow compacted indicator", () => {
  it("marks a compacted conversation", () => {
    renderRow({
      kind: "conversation",
      key: "conversation:7",
      conversation: conversation(COMPACTED_AT),
      attention: "idle",
      ranges: [],
    });
    expect(screen.getByRole("img", { name: COMPACTED_LABEL })).toBeInTheDocument();
  });

  it("leaves a whole conversation unmarked", () => {
    renderRow({
      kind: "conversation",
      key: "conversation:7",
      conversation: conversation(null),
      attention: "idle",
      ranges: [],
    });
    expect(screen.queryByRole("img", { name: /Compacted/ })).not.toBeInTheDocument();
  });

  it("marks a message found in a compacted conversation", () => {
    renderRow({ kind: "message", key: "message:3", hit: hit(COMPACTED_AT) });
    expect(screen.getByRole("img", { name: COMPACTED_LABEL })).toBeInTheDocument();
  });

  it("leaves a message from a whole conversation unmarked", () => {
    renderRow({ kind: "message", key: "message:3", hit: hit(null) });
    expect(screen.queryByRole("img", { name: /Compacted/ })).not.toBeInTheDocument();
  });
});
