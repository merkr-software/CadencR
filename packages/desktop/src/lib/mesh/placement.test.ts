import { describe, expect, it } from "vitest";
import type { PlacementAnswer, PlacementEntry } from "@/api/generated";
import { translateUi } from "@/lib/i18n/ui";
import type { RegistryMachine } from "@/stores/machine-registry-store";
import {
  entryLine,
  exclusionsLine,
  parsePlacementSummary,
  placementSummary,
  unreachableMachineIds,
} from "./placement";

const t = translateUi;

function entry(
  overrides: Partial<PlacementEntry> & Pick<PlacementEntry, "node_id">,
): PlacementEntry {
  return {
    name: overrides.node_id,
    is_self: false,
    eligible: true,
    reasons: [],
    exclusions: [],
    detail: null,
    ...overrides,
  };
}

const ANSWER: PlacementAnswer = {
  chosen: { node_id: "b", name: "devbox" },
  pinned_node_id: null,
  ranked: [
    entry({ node_id: "b", name: "devbox", reasons: ["has_project", "less_loaded"] }),
    entry({ node_id: "c", name: "nas", eligible: false, exclusions: ["offline"] }),
    entry({
      node_id: "d",
      name: "ci",
      eligible: false,
      exclusions: ["provider_signed_out", "at_capacity"],
    }),
  ],
};

describe("placement text", () => {
  it("says why a machine ranks or is out in a few words", () => {
    expect(entryLine(ANSWER.ranked[0], t)).toBe("has the project, less busy");
    expect(entryLine(ANSWER.ranked[2], t)).toBe("agent signed out, at capacity");
    expect(exclusionsLine(ANSWER, t)).toBe("nas (offline) · ci (agent signed out, at capacity)");
  });
});

describe("placement summary", () => {
  it("keeps the chosen machine and its reasons, and reads back what another version wrote", () => {
    const summary = placementSummary(ANSWER, new Date("2026-12-11T10:00:00Z"));
    expect(summary).toEqual({
      node_id: "b",
      name: "devbox",
      reasons: ["has_project", "less_loaded"],
      decided_at: "2026-12-11T10:00:00.000Z",
    });
    expect(parsePlacementSummary(JSON.stringify(summary))).toEqual({ value: summary, error: null });
    const newer = JSON.stringify({ ...summary, reasons: ["has_project", "closest"] });
    expect(parsePlacementSummary(newer).value?.reasons).toEqual(["has_project"]);
    expect(parsePlacementSummary(undefined)).toEqual({ value: null, error: null });
    // Unreadable is an error, never "no summary".
    expect(parsePlacementSummary("not json").error).not.toBeNull();
    expect(parsePlacementSummary('{"node_id":""}').error).toBe("a placement summary");
    expect(placementSummary({ ...ANSWER, chosen: null })).toBeNull();
  });
});

describe("unreachableMachineIds", () => {
  const machine = (overrides: Partial<RegistryMachine>): RegistryMachine =>
    ({
      nodeId: "x",
      name: "x",
      baseUrl: "https://x",
      connection: "online",
      ...overrides,
    }) as RegistryMachine;

  it("lists the machines the mesh hears from but this client cannot call", () => {
    const machines = {
      ok: machine({ nodeId: "ok" }),
      cert: machine({ nodeId: "cert", connection: "cert_untrusted" }),
      noUrl: machine({ nodeId: "noUrl", baseUrl: null }),
      off: machine({ nodeId: "off", connection: "offline" }),
    };
    expect(unreachableMachineIds(["ok", "cert", "noUrl", "off", "gone"], machines)).toEqual([
      "cert",
      "noUrl",
    ]);
  });
});
