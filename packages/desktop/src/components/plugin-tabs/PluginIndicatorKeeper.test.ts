import { describe, expect, it } from "vitest";

import type { PluginIndicatorList } from "@/api/generated";

import { indicatorsLeftBehind } from "./PluginIndicatorKeeper";

const shown = (feature_id: number, plugin_id: string) => ({
  feature_id,
  plugin_id,
  indicators: [{ icon: "tag" as const }],
  updated_at: "2026-12-25T10:00:00Z",
});
const LIST: PluginIndicatorList = {
  plugins: [],
  shown: [shown(1, "vcs"), shown(2, "vcs"), shown(1, "notes")],
};

describe("indicatorsLeftBehind", () => {
  it("closes those of a replacement taken away, where it is not a tab of its own", () => {
    const placed = [{ featureId: 2, pluginId: "vcs" }];
    expect(indicatorsLeftBehind({ git: "vcs" }, { git: "other" }, LIST, placed)).toEqual([
      { featureId: 1, pluginId: "vcs" },
    ]);
    expect(indicatorsLeftBehind({ git: "vcs" }, {}, LIST, [])).toHaveLength(2);
  });

  it("closes nothing while the plugin still stands in for a tab", () => {
    expect(indicatorsLeftBehind({ git: "vcs" }, { git: "vcs" }, LIST, [])).toEqual([]);
    expect(indicatorsLeftBehind({ git: "vcs" }, { editor: "vcs" }, LIST, [])).toEqual([]);
    expect(indicatorsLeftBehind({}, { git: "vcs" }, LIST, [])).toEqual([]);
  });
});
