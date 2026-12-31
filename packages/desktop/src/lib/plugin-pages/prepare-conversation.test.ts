// @vitest-environment happy-dom
import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { forgetDeletedFeature } from "@/components/project-feature-navigation";
import { composerKeyFor, useComposerContextStore } from "@/stores/composer-context-store";
import { serviceError } from "@/components/settings/custom-tabs/custom-tabs-fixtures";
import { usePreparedConversationStore } from "@/stores/prepared-conversation-store";

import {
  discardPreparedConversation,
  openConversation,
  prepareConversation,
} from "./prepare-conversation";

const api = vi.hoisted(() => ({
  createFeature: vi.fn(),
  deleteFeature: vi.fn(),
  getFeature: vi.fn(),
  linkForgeConversation: vi.fn(),
  getGetFeatureQueryOptions: (id: number) => ({
    queryKey: ["feature", id],
    queryFn: () => ({ id, status: "provisional" }),
  }),
  setFeatureSetting: vi.fn(),
}));
const go = vi.hoisted(() => vi.fn());
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  ...api,
}));
vi.mock("@/lib/conversation-route", () => ({ navigateToConversation: go }));

const PLUGIN = {
  id: "tickets",
  name: "Tickets",
  version: "1.0.0",
  networked: true,
  hasCommands: false,
  keepsCommandsRunning: false,
  hasBackend: false,
  shortcuts: [],
};
const TICKET = { key: "ABC-1", title: "Fix it", url: "https://acme.example.com/browse/ABC-1" };
const REQUEST = { projectId: 3, draft: "Look into ABC-1", ticket: TICKET };
const app = { navigate: vi.fn(), queryClient: new QueryClient() };
const tray = (id: number) => useComposerContextStore.getState().items[composerKeyFor(id)] ?? [];

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useComposerContextStore.setState({ items: {} });
  usePreparedConversationStore.setState({ records: {} });
  api.createFeature.mockResolvedValue({ id: 12 });
  api.deleteFeature.mockResolvedValue({ success: true });
  api.setFeatureSetting.mockResolvedValue({ success: true });
});

describe("prepareConversation", () => {
  it("saves the draft and the ticket, then opens the conversation", async () => {
    await prepareConversation(app, PLUGIN, REQUEST);
    expect(api.setFeatureSetting).toHaveBeenCalledWith(12, {
      key: "draft_prompt",
      value: "Look into ABC-1",
    });
    expect(api.createFeature).toHaveBeenCalledWith(
      expect.objectContaining({ project_id: 3, provisional: true }),
    );
    // The service knows no ticket: without this the draft would look empty.
    expect(api.setFeatureSetting).toHaveBeenCalledWith(12, { key: "draft_extras", value: "true" });
    expect(tray(12)).toMatchObject([{ kind: "ticket", label: "ABC-1", detail: "Fix it" }]);
    expect(usePreparedConversationStore.getState().records[12]).toEqual({
      pluginId: "tickets",
      pageName: "Tickets",
      projectId: 3,
    });
    expect(go).toHaveBeenCalledWith(app.navigate, 3, 12, { featureKnown: true });
    await discardPreparedConversation(app, 12, 3);
  });

  it("leaves nothing behind when the draft cannot be saved", async () => {
    api.setFeatureSetting.mockRejectedValue(new Error("disk full"));
    await expect(prepareConversation(app, PLUGIN, REQUEST)).rejects.toThrow();
    expect(api.deleteFeature).toHaveBeenCalledWith(12, { only_unused: true });
    expect(go).not.toHaveBeenCalled();
    expect(usePreparedConversationStore.getState().records).toEqual({});
  });
});

describe("a conversation about a pull request", () => {
  const about = {
    kind: "pull",
    repository: "https://github.com/acme/app",
    number: 4,
    purpose: "review",
  } as const;

  it("is linked to it", async () => {
    await prepareConversation(app, PLUGIN, { ...REQUEST, about });
    expect(api.linkForgeConversation).toHaveBeenCalledWith({ feature_id: 12, ...about });
  });

  it("leaves nothing behind when the link cannot be saved", async () => {
    api.linkForgeConversation.mockRejectedValueOnce(new Error("disk full"));
    await expect(prepareConversation(app, PLUGIN, { ...REQUEST, about })).rejects.toThrow();
    expect(api.deleteFeature).toHaveBeenCalledWith(12, { only_unused: true });
    expect(go).not.toHaveBeenCalled();
  });

  it("opens again in its own project", async () => {
    api.getFeature.mockResolvedValue({ id: 12, project_id: 3 });
    await openConversation(app.navigate, 12);
    expect(go).toHaveBeenCalledWith(app.navigate, 3, 12, { featureKnown: true });
  });
});

describe("discardPreparedConversation", () => {
  it("deletes the conversation, its ticket and its record", async () => {
    await prepareConversation(app, PLUGIN, REQUEST);
    expect(await discardPreparedConversation(app, 12, 3)).toBe("removed");
    expect(api.deleteFeature).toHaveBeenCalledWith(12, { only_unused: true });
    expect(tray(12)).toEqual([]);
    expect(usePreparedConversationStore.getState().records).toEqual({});
    expect(Object.keys(localStorage)).toEqual([]);
  });

  it("keeps a conversation in which a prompt was sent just before", async () => {
    await prepareConversation(app, PLUGIN, REQUEST);
    api.deleteFeature.mockRejectedValue(serviceError(409, "FEATURE_IN_USE", "kept"));
    expect(await discardPreparedConversation(app, 12, 3)).toBe("in-use");
    expect(tray(12)).toHaveLength(1);
    // It is the user's conversation now: nothing left to cancel.
    expect(usePreparedConversationStore.getState().records).toEqual({});
  });

  it("keeps everything when the conversation could not be deleted", async () => {
    await prepareConversation(app, PLUGIN, REQUEST);
    api.deleteFeature.mockRejectedValue(new Error("offline"));
    await expect(discardPreparedConversation(app, 12, 3)).rejects.toThrow("offline");
    expect(tray(12)).toHaveLength(1);
    expect(usePreparedConversationStore.getState().records[12]).toBeDefined();
  });
});

it("leaves nothing of a prepared conversation, even one not opened since a reload", () => {
  const attach = (featureId: number) => {
    useComposerContextStore
      .getState()
      .add(composerKeyFor(featureId), { kind: "ticket", label: "#1", content: "secret plan" });
    usePreparedConversationStore
      .getState()
      .add(featureId, { pluginId: "tickets", pageName: "Tickets", projectId: 3 });
  };
  attach(12);
  attach(13);
  useComposerContextStore.setState({ items: {} });

  forgetDeletedFeature(new QueryClient(), 12);

  const stored = Object.entries({ ...localStorage });
  expect(stored.filter(([, value]) => String(value).includes("secret plan"))).toHaveLength(1);
  expect(Object.keys(usePreparedConversationStore.getState().records)).toEqual(["13"]);
});
