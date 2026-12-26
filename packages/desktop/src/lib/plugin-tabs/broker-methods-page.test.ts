import { describe, expect, it, vi } from "vitest";

import { PAGE_METHODS, pageRuntime } from "./broker-methods-page";
import type { BrokerRuntime } from "./broker-runtime";

const PLUGIN = {
  id: "jira",
  name: "Jira",
  version: "1.0.0",
  networked: true,
  hasCommands: false,
  hasBackend: false,
  shortcuts: [],
};
const TICKET = { key: "ABC-1", title: "Fix it", url: "https://acme.atlassian.net/browse/ABC-1" };

function setup({ scopes = ["conversations:prepare"], visible = true, page = true } = {}) {
  const app = {
    prepareConversation: vi.fn(async () => undefined),
    openConversation: vi.fn(async () => undefined),
    openSettings: vi.fn(),
  };
  const runtime = {
    plugin: PLUGIN,
    grant: { get: async () => ({ scopes }) },
    page: page ? pageRuntime(() => visible, app) : undefined,
  } as unknown as BrokerRuntime;
  const call = (method: string, params: unknown = {}) => PAGE_METHODS[method](params, runtime);
  return { app, call };
}

describe("conversations.prepare", () => {
  it("hands a validated request to the app, with the plugin that asked", async () => {
    const { app, call } = setup();
    const request = {
      projectId: 1,
      draft: "Look into this",
      ticket: TICKET,
      about: { kind: "pull", repository: "https://github.com/a/b", number: 4, purpose: "review" },
    };
    await call("conversations.prepare", request);
    expect(app.prepareConversation).toHaveBeenCalledWith(PLUGIN, request);
  });

  it.each([
    ["a missing scope", { scopes: ["projects:read"] }, "PLUGIN_SCOPE_DENIED"],
    ["a hidden page", { visible: false }, "CAPABILITY_DENIED"],
    ["a tab", { page: false }, "CAPABILITY_DENIED"],
  ])("refuses %s", async (_name, options, code) => {
    const { app, call } = setup(options);
    await expect(call("conversations.prepare", { projectId: 1 })).rejects.toMatchObject({ code });
    expect(app.prepareConversation).not.toHaveBeenCalled();
  });

  it.each([
    ["a shell command as a draft", { projectId: 1, draft: "  !rm -rf ." }],
    ["an unknown field", { projectId: 1, send: true }],
    [
      "a subject it does not know",
      {
        projectId: 1,
        about: { kind: "wiki", repository: "https://a.b", number: 1, purpose: "work" },
      },
    ],
    ["a ticket link that is not https", { projectId: 1, ticket: { ...TICKET, url: "file:///x" } }],
    [
      "a ticket too long to read",
      { projectId: 1, ticket: { ...TICKET, body: "x".repeat(64_001) } },
    ],
  ])("refuses %s", async (_name, request) => {
    const { app, call } = setup();
    await expect(call("conversations.prepare", request)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(app.prepareConversation).not.toHaveBeenCalled();
  });

  it("prepares one conversation at a time", async () => {
    const { app, call } = setup();
    let finish = (): void => undefined;
    app.prepareConversation.mockReturnValueOnce(
      new Promise((done) => (finish = () => done(undefined))),
    );
    const first = call("conversations.prepare", { projectId: 1 });
    await vi.waitFor(() => expect(app.prepareConversation).toHaveBeenCalledTimes(1));
    await expect(call("conversations.prepare", { projectId: 1 })).rejects.toMatchObject({
      code: "CAPABILITY_DENIED",
    });
    finish();
    await first;
    await call("conversations.prepare", { projectId: 1 });
    expect(app.prepareConversation).toHaveBeenCalledTimes(2);
  });
});

describe("conversations.open", () => {
  it("shows a conversation while the page is on screen", async () => {
    const { app, call } = setup();
    await call("conversations.open", { featureId: 7 });
    expect(app.openConversation).toHaveBeenCalledWith(7);
  });

  it.each([
    ["a missing scope", { scopes: ["projects:read"] }, "PLUGIN_SCOPE_DENIED"],
    ["a hidden page", { visible: false }, "CAPABILITY_DENIED"],
    ["a tab", { page: false }, "CAPABILITY_DENIED"],
  ])("refuses %s", async (_name, options, code) => {
    const { app, call } = setup(options);
    await expect(call("conversations.open", { featureId: 7 })).rejects.toMatchObject({ code });
    expect(app.openConversation).not.toHaveBeenCalled();
  });
});

describe("ui.openSettings", () => {
  it("opens the settings of a page on screen only", async () => {
    const shown = setup();
    await shown.call("ui.openSettings");
    expect(shown.app.openSettings).toHaveBeenCalledTimes(1);
    const hidden = setup({ visible: false });
    await expect(hidden.call("ui.openSettings")).rejects.toMatchObject({
      code: "CAPABILITY_DENIED",
    });
  });
});
