import { beforeEach, describe, expect, it, vi } from "vitest";

import { DATA_METHODS } from "./broker-methods-data";
import type { BrokerRuntime } from "./broker-runtime";
import { settleConfirmation, usePluginTabRuntimeStore } from "./runtime-store";

const PATH = "/api/plugin-tabs/self/pulls/12/merge";
const REQUEST = {
  method: "POST",
  path: PATH,
  query: { project_id: "1", repository: "https://github.com/acme/shop" },
  body: JSON.stringify({ action: "merge", method: "squash", expected_head_sha: "abc" }),
};

function setup({ scopes = ["pulls:merge"], visible = true, page = true } = {}) {
  const send = vi.fn(async (_request: { headers?: Record<string, string> }) =>
    Response.json({ outcome: "merged" }),
  );
  const runtime = {
    instanceId: "page:github",
    plugin: { name: "GitHub" },
    grant: { get: async () => ({ scopes }) },
    http: { send },
    page: page ? { isVisible: () => visible } : null,
  } as unknown as BrokerRuntime;
  const request = (params: object) => DATA_METHODS["api.request"](params, runtime);
  return { send, request };
}

async function asked() {
  await vi.waitFor(() => expect(usePluginTabRuntimeStore.getState().confirmations).toHaveLength(1));
  return usePluginTabRuntimeStore.getState().confirmations[0];
}

beforeEach(() => usePluginTabRuntimeStore.setState({ confirmations: [] }));

describe("a merge asked for by a page", () => {
  it("goes out once the user confirmed what the request says", async () => {
    const { send, request } = setup();
    const merged = request(REQUEST);
    const confirmation = await asked();
    expect(confirmation).toMatchObject({
      kind: "merge",
      pluginName: "GitHub",
      repository: "https://github.com/acme/shop",
      number: 12,
      action: "merge",
      method: "squash",
      deletesBranch: false,
    });
    expect(send).not.toHaveBeenCalled();
    settleConfirmation(confirmation.id, true);
    await merged;
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        path: PATH,
        body: REQUEST.body,
        headers: { "x-cadencr-confirmed": "merge" },
      }),
    );
  });

  it("never goes out when the user says no", async () => {
    const { send, request } = setup();
    const merged = request(REQUEST);
    const refused = expect(merged).rejects.toMatchObject({ code: "USER_DECLINED" });
    settleConfirmation((await asked()).id, false);
    await refused;
    expect(send).not.toHaveBeenCalled();
  });

  it("is asked one at a time", async () => {
    const { request } = setup();
    const first = request(REQUEST);
    const { id } = await asked();
    await expect(request(REQUEST)).rejects.toMatchObject({ code: "CAPABILITY_DENIED" });
    settleConfirmation(id, true);
    await first;
  });

  it.each([
    ["a hidden page", { visible: false }, {}, "CAPABILITY_DENIED"],
    ["a tab", { page: false }, {}, "CAPABILITY_DENIED"],
    ["no repository", {}, { query: { project_id: "1" } }, "BAD_REQUEST"],
    ["an action it cannot name", {}, { body: '{"action":"force"}' }, "BAD_REQUEST"],
    ["a body that is not JSON", {}, { body: "{" }, "BAD_REQUEST"],
  ])("refuses %s without asking", async (_name, options, change, code) => {
    const { send, request } = setup(options);
    await expect(request({ ...REQUEST, ...change })).rejects.toMatchObject({ code });
    expect(usePluginTabRuntimeStore.getState().confirmations).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ["without the permission", { scopes: ["pulls:read"] }, REQUEST],
    ["written another way", {}, { ...REQUEST, path: "/api/plugin-tabs/self/pulls/12/%6Derge" }],
    ["written with a longer number", {}, { ...REQUEST, path: PATH.replace("12", "012") }],
  ])(
    "%s, goes out without the confirmation the service requires",
    async (_name, options, params) => {
      const { send, request } = setup(options);
      await request(params);
      expect(send.mock.calls[0]?.[0].headers).toBeUndefined();
    },
  );

  it("leaves reading and cancelling alone", async () => {
    const { send, request } = setup();
    await request({ method: "GET", path: PATH, query: REQUEST.query });
    await request({ method: "DELETE", path: PATH, query: REQUEST.query });
    expect(send).toHaveBeenCalledTimes(2);
  });
});
