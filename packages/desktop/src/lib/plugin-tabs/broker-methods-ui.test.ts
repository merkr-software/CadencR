import { describe, expect, it, vi } from "vitest";

import { brokerCapabilities } from "./broker-capabilities";
import { BrokerError } from "./broker-errors";
import type { PluginHttpRequest } from "./broker-http";
import { UI_METHODS } from "./broker-methods-ui";
import type { BrokerRuntime } from "./broker-runtime";

function setup(surface: BrokerRuntime["surface"] = "tab") {
  const sendOk = vi.fn(async (_request: PluginHttpRequest) => new Response(null, { status: 204 }));
  const runtime = {
    plugin: {},
    http: { sendOk },
    grant: { get: async () => ({ scopes: [] }) },
    surface,
    page: null,
  } as unknown as BrokerRuntime;
  const set = (params: unknown) => UI_METHODS["ui.setIndicators"]!(params, runtime);
  return { runtime, sendOk, set };
}

describe("ui.setIndicators", () => {
  const checks = { icon: "eye", text: "3", tone: "warning", tooltip: "3 checks are waiting" };

  it.each([
    ["stores them under the tab's token", [checks, { icon: "clock" }]],
    ["clears them", []],
  ])("%s", async (_name, indicators) => {
    const { sendOk, set } = setup();
    await expect(set({ indicators })).resolves.toEqual({ result: null });
    expect(sendOk).toHaveBeenLastCalledWith({
      method: "PUT",
      path: "/api/plugin-tabs/self/indicators",
      body: JSON.stringify({ indicators }),
      contentType: "application/json",
    });
  });

  it.each([
    ["no list at all", {}],
    ["an indicator without an icon", { indicators: [{ text: "3" }] }],
    ["an icon of its own", { indicators: [{ icon: "<svg/>" }] }],
    ["a color of its own", { indicators: [{ icon: "x", tone: "#ff0000" }] }],
    ["an unknown field", { indicators: [{ icon: "x", size: 3 }] }],
    ["a text that is not one", { indicators: [{ icon: "x", text: 3 }] }],
    ["more than the button has room for", { indicators: [checks, checks, checks, checks] }],
  ])("refuses %s", async (_name, params) => {
    const { sendOk, set } = setup();
    await expect(set(params)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(sendOk).not.toHaveBeenCalled();
  });

  it("tells the plugin why the service refused", async () => {
    const { sendOk, set } = setup();
    sendOk.mockRejectedValueOnce(new BrokerError("BAD_REQUEST", "text is over 4 characters"));
    await expect(set({ indicators: [{ icon: "x", text: "12345" }] })).rejects.toMatchObject({
      message: "text is over 4 characters",
    });
  });

  it.each(["page", "editor"] as const)(
    "is a tab's: a %s has no row of its own",
    async (surface) => {
      const { runtime, sendOk, set } = setup(surface);
      await expect(set({ indicators: [] })).rejects.toMatchObject({ code: "CAPABILITY_DENIED" });
      expect(sendOk).not.toHaveBeenCalled();
      expect(await brokerCapabilities(runtime, false)).not.toContain("ui.setIndicators");
      expect(await brokerCapabilities(setup().runtime, false)).toContain("ui.setIndicators");
    },
  );
});
