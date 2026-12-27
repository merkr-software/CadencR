import { describe, expect, it } from "vitest";

import {
  getPluginIndicatorsQueryKey,
  type PluginIndicator,
  type PluginIndicatorList,
  type TabAccessLevel,
} from "@/api/generated";
import { pluginTabInstanceId } from "@/lib/plugin-tabs/instance-id";
import { setPluginTabBadge } from "@/lib/plugin-tabs/runtime-store";
import { renderWithQueries, seedQuery } from "@/test-fixtures/render-with-queries";
import { act, screen } from "@/test-utils";

import { PluginTabDetails, PluginTabSignal } from "./PluginTabSignal";

const TAB = { featureId: 7, pluginId: "ci" };
const JOBS: PluginIndicator[] = [
  { icon: "x", text: "2", tone: "error", tooltip: "2 jobs failed" },
  { icon: "check", text: "14", tone: "success", tooltip: "14 jobs passed" },
  { icon: "clock" },
];

const shown = (indicators: PluginIndicator[]): PluginIndicatorList => ({
  plugins: [{ plugin_id: "ci", name: "CI" }],
  shown: [
    { feature_id: 7, plugin_id: "ci", indicators, updated_at: new Date().toISOString() },
  ].filter(() => indicators.length > 0),
});

const render = (ui: React.JSX.Element, indicators: PluginIndicator[] = JOBS) =>
  renderWithQueries((client) => {
    seedQuery(client, getPluginIndicatorsQueryKey(), shown(indicators));
  })(ui);

const icons = () =>
  [...document.querySelectorAll("[data-indicator-icon]")].map((icon) =>
    icon.getAttribute("data-indicator-icon"),
  );

describe("what a custom tab's button says", () => {
  it("is every indicator, in the plugin's order", () => {
    render(<PluginTabSignal {...TAB} />);

    expect(icons()).toEqual(["x", "check", "clock"]);
    const signal = screen.getByRole("img", { name: /^CI · just now/ });
    expect(signal).toHaveTextContent("214");
    expect(document.querySelector('[data-plugin-tab-indicator="error"]')).toHaveTextContent("2");
  });

  it("is the badge while the view sets one", () => {
    render(<PluginTabSignal {...TAB} />);
    const instance = pluginTabInstanceId(TAB.featureId, TAB.pluginId);

    act(() => setPluginTabBadge(instance, "new"));
    expect(screen.getByText("new")).toBeInTheDocument();
    expect(icons()).toEqual([]);
    act(() => setPluginTabBadge(instance, null));
    expect(icons()).toEqual(["x", "check", "clock"]);
  });

  it("is not what the same plugin says elsewhere", () => {
    render(<PluginTabSignal {...TAB} featureId={8} />);
    expect(icons()).toEqual([]);
  });
});

describe("what a custom tab's tooltip adds to its name", () => {
  const details = (level: TabAccessLevel, indicators: PluginIndicator[]) =>
    render(<PluginTabDetails {...TAB} level={level} />, indicators).container;

  it("is each sentence beside its icon, their age, and what the tab may run", () => {
    const root = details("backend", JOBS);

    // The bare clock has no words: nothing to add to it here.
    expect(icons()).toEqual(["x", "check"]);
    expect(root).toHaveTextContent("2 jobs failed14 jobs passedjust nowNative code");
    expect(root.querySelector('[data-access-mark="backend"]')).not.toBeNull();
  });

  it("is nothing for a read-only tab that reports nothing", () => {
    expect(details("ui", [])).toBeEmptyDOMElement();
    expect(details("commands", [])).toHaveTextContent("Runs commands");
  });
});
