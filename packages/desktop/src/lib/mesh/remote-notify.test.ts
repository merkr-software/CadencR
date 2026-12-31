// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Feature } from "@/api/generated";
import type { NotificationMode } from "@/lib/notification-mode";
import { useMachineRegistryStore, type RegistryMachine } from "@/stores/machine-registry-store";
import type { RemoteStatusTransition } from "@/stores/remote-status-store";

const bridge = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("@/lib/desktop-bridge", () => ({ desktopBridge: bridge }));

const settings = vi.hoisted(() => ({
  mode: "native" as NotificationMode,
  permitted: true,
}));
vi.mock("@/lib/notify-agent-done", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/notify-agent-done")>()),
  readNotificationMode: () => settings.mode,
  statusEmoji: (status: string) => `<${status}>`,
  systemNotificationsPermitted: () => settings.permitted,
}));

const machine = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/mesh/machine-registry", () => ({
  getMachineClient: (nodeId: string) => (nodeId === "node-b" ? machine : null),
}));

const toasts = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: toasts }));

const {
  eventKey,
  isWatchingRemoteConversation,
  notifyRemoteTransitions,
  notifyStatus,
  resetRemoteNotificationsForTest,
} = await import("./remote-notify");

const NODE = "node-b";
const UUID = "aaaaaaaa-0000-4000-8000-000000000011";

function feature(id: number, uuid: string, title: string): Feature {
  return { id, uuid, title } as Feature;
}

function listFeatures(features: Feature[]): void {
  useMachineRegistryStore.setState({
    machines: { [NODE]: { nodeId: NODE, name: "Studio" } as RegistryMachine },
    snapshots: { [NODE]: { projects: [], features, fetchedAt: 0, cached: false } },
  });
}

function transition(overrides: Partial<RemoteStatusTransition>): RemoteStatusTransition {
  return {
    sessionId: 1,
    featureId: 11,
    prevStatus: "agent",
    nextStatus: "question",
    failed: false,
    requestId: "req-1",
    prevRequestId: null,
    turnStartedAtMs: 1_000,
    ...overrides,
  };
}

/** The machine's answers: its open gate (none by default, a 404), its latest reply. */
const served = {
  gate: null as Record<string, unknown> | null,
  gateError: null as Error | null,
  /** The conversation as its machine has it now. */
  feature: null as Feature | null,
};

function notFound(): Error {
  return Object.assign(new Error("404"), { isAxiosError: true, response: { status: 404 } });
}

function serve(path: string): Promise<unknown> {
  if (/^\/api\/features\/\d+$/.test(path))
    return served.feature ? Promise.resolve(served.feature) : Promise.reject(notFound());
  if (!path.endsWith("/pending-gate"))
    return Promise.resolve({ preview: "Need approval to run tests" });
  if (served.gateError) return Promise.reject(served.gateError);
  return served.gate ? Promise.resolve(served.gate) : Promise.reject(notFound());
}

function setHash(hash: string): void {
  window.location.hash = hash;
}

/** Let the queued notification (preview fetch, then the bridge call) settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("notifyRemoteTransitions", () => {
  beforeEach(() => {
    resetRemoteNotificationsForTest();
    bridge.notify.mockReset().mockResolvedValue(undefined);
    served.gate = null;
    served.gateError = null;
    served.feature = feature(11, UUID, "Fix login");
    machine.get.mockReset().mockImplementation(serve);
    toasts.error.mockReset();
    settings.mode = "native";
    settings.permitted = true;
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    setHash("");
    listFeatures([feature(11, UUID, "Fix login")]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("notifies a gate with the machine's route and the reply preview", async () => {
    notifyRemoteTransitions(NODE, [transition({})]);

    await vi.waitFor(() => expect(bridge.notify).toHaveBeenCalledTimes(1));
    expect(machine.get).toHaveBeenCalledWith("/api/features/11/message-preview");
    expect(bridge.notify).toHaveBeenCalledWith({
      title: expect.stringMatching(/^<needs_input> \| .*Fix login.*Studio/),
      body: "Need approval to run tests",
      routeType: "machine",
      machineId: NODE,
      conversationUuid: UUID,
      mode: "native",
    });
  });

  it("sends the notch choice as a system banner, and in-app as in-app", async () => {
    settings.mode = "notch";
    notifyRemoteTransitions(NODE, [transition({})]);
    await vi.waitFor(() => expect(bridge.notify).toHaveBeenCalledTimes(1));
    expect(bridge.notify).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "native" }));

    settings.mode = "in_app";
    notifyRemoteTransitions(NODE, [transition({ requestId: "req-2" })]);
    await vi.waitFor(() => expect(bridge.notify).toHaveBeenCalledTimes(2));
    expect(bridge.notify).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "in_app" }));
  });

  it("notifies the same event once, however many times it arrives", async () => {
    notifyRemoteTransitions(NODE, [transition({})]);
    notifyRemoteTransitions(NODE, [transition({ prevStatus: undefined })]);
    await settle();
    expect(bridge.notify).toHaveBeenCalledTimes(1);
  });

  it("notifies a gate that replaces another while the session keeps waiting", async () => {
    notifyRemoteTransitions(NODE, [transition({})]);
    const replaced = transition({
      prevStatus: "question",
      requestId: "req-2",
      prevRequestId: "req-1",
    });
    notifyRemoteTransitions(NODE, [replaced]);
    // The same replacement again (a snapshot after a reconnect) is not new.
    notifyRemoteTransitions(NODE, [replaced]);
    await settle();
    expect(bridge.notify).toHaveBeenCalledTimes(2);
  });

  it("notifies a finished turn as completed and a failed one as an error", async () => {
    notifyRemoteTransitions(NODE, [transition({ nextStatus: "idle", requestId: null })]);
    await vi.waitFor(() => expect(bridge.notify).toHaveBeenCalledTimes(1));
    expect(bridge.notify).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: expect.stringMatching(/^<completed> \| /) }),
    );

    notifyRemoteTransitions(NODE, [
      transition({ nextStatus: "idle", failed: true, requestId: null, turnStartedAtMs: 2_000 }),
    ]);
    await vi.waitFor(() => expect(bridge.notify).toHaveBeenCalledTimes(2));
    expect(bridge.notify).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: expect.stringMatching(/^<error> \| /) }),
    );
  });

  it("sends nothing when notifications are off", async () => {
    settings.mode = "off";
    notifyRemoteTransitions(NODE, [transition({})]);
    await settle();
    expect(bridge.notify).not.toHaveBeenCalled();
  });

  it("sends nothing while the user watches that conversation", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    setHash(`#/machines/${NODE}/conversations/${UUID}`);
    notifyRemoteTransitions(NODE, [transition({})]);
    await settle();
    expect(bridge.notify).not.toHaveBeenCalled();
  });

  it("waits for the machine to list a conversation started a moment ago", async () => {
    listFeatures([]);
    notifyRemoteTransitions(NODE, [transition({})]);
    await settle();
    expect(bridge.notify).not.toHaveBeenCalled();

    listFeatures([feature(11, UUID, "Fix login")]);
    await vi.waitFor(() => expect(bridge.notify).toHaveBeenCalledTimes(1));
    expect(bridge.notify).toHaveBeenCalledWith(expect.objectContaining({ conversationUuid: UUID }));
  });

  it("titles it as the conversation is named now, not as the list last read it", async () => {
    listFeatures([feature(11, UUID, "Session 1")]);
    served.feature = feature(11, UUID, "Test de ping Bravo");
    notifyRemoteTransitions(NODE, [transition({ prevStatus: "agent", nextStatus: "idle" })]);

    await vi.waitFor(() => expect(bridge.notify).toHaveBeenCalledTimes(1));
    expect(bridge.notify.mock.calls[0]?.[0].title).toMatch(/Test de ping Bravo.*Studio/);
  });

  it("falls back to the title when the preview can't be read", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    machine.get.mockRejectedValue(new Error("offline"));
    notifyRemoteTransitions(NODE, [transition({})]);
    await vi.waitFor(() => expect(bridge.notify).toHaveBeenCalledTimes(1));
    expect(bridge.notify).toHaveBeenCalledWith(expect.objectContaining({ body: "Fix login" }));
  });

  it("toasts a notification the bridge could not send", async () => {
    bridge.notify.mockRejectedValue(new Error("denied"));
    notifyRemoteTransitions(NODE, [transition({})]);
    await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledTimes(1));
  });
});

describe("notifyRemoteTransitions with an open gate", () => {
  beforeEach(() => {
    resetRemoteNotificationsForTest();
    bridge.notify.mockReset().mockResolvedValue(undefined);
    served.gate = null;
    served.gateError = null;
    machine.get.mockReset().mockImplementation(serve);
    settings.mode = "native";
    settings.permitted = true;
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    setHash("");
    listFeatures([feature(11, UUID, "Fix login")]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function notifiedBody(payload: Record<string, unknown>, kind: string): Promise<unknown> {
    served.gate = { session_id: 1, request_id: "req-1", kind, payload };
    notifyRemoteTransitions(NODE, [transition({})]);
    await vi.waitFor(() => expect(bridge.notify).toHaveBeenCalledTimes(1));
    // Read on that machine, with its client, under its own feature id.
    expect(machine.get).toHaveBeenCalledWith("/api/features/11/pending-gate", {
      signal: undefined,
    });
    return bridge.notify.mock.calls[0]?.[0]?.body;
  }

  it("tells the permission's tool and target, read on its machine", async () => {
    const body = await notifiedBody(
      { tool_name: "Bash", tool_input: { command: "echo smoke > qa-smoke.txt" } },
      "permission",
    );
    expect(body).toBe("Bash: echo smoke > qa-smoke.txt");
    expect(machine.get).not.toHaveBeenCalledWith("/api/features/11/message-preview");
  });

  it("tells the first question", async () => {
    const body = await notifiedBody(
      {
        tool_name: "AskUserQuestion",
        tool_input: { questions: [{ question: "Deploy where?", options: [{ label: "Staging" }] }] },
      },
      "question",
    );
    expect(body).toBe("Deploy where?");
  });

  it("tells a plan is ready, with its title", async () => {
    const body = await notifiedBody(
      { tool_name: "ExitPlanMode", tool_input: { plan: "## Cart refactor\n\n1. Split" } },
      "plan",
    );
    expect(body).toBe("Plan ready for review: Cart refactor");
  });

  it("does not describe a gate that replaced the notified one", async () => {
    served.gate = {
      session_id: 1,
      request_id: "req-2",
      kind: "permission",
      payload: { tool_name: "Bash", tool_input: { command: "rm -rf build" } },
    };
    notifyRemoteTransitions(NODE, [transition({ requestId: "req-1" })]);
    await vi.waitFor(() => expect(bridge.notify).toHaveBeenCalledTimes(1));
    expect(bridge.notify).toHaveBeenCalledWith(
      expect.objectContaining({ body: "Need approval to run tests" }),
    );
  });

  it("falls back to the reply preview when the gate can't be read, and reports it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    served.gateError = new Error("machine offline");
    notifyRemoteTransitions(NODE, [transition({})]);
    await vi.waitFor(() => expect(bridge.notify).toHaveBeenCalledTimes(1));
    expect(bridge.notify).toHaveBeenCalledWith(
      expect.objectContaining({ body: "Need approval to run tests" }),
    );
    expect(warn).toHaveBeenCalledWith("[notify] pending gate fetch failed:", "machine offline");
  });

  it("keeps the reply preview for a finished turn", async () => {
    served.gate = { session_id: 1, request_id: "req-1", kind: "permission", payload: {} };
    notifyRemoteTransitions(NODE, [transition({ nextStatus: "idle", requestId: null })]);
    await vi.waitFor(() => expect(bridge.notify).toHaveBeenCalledTimes(1));
    expect(bridge.notify).toHaveBeenCalledWith(
      expect.objectContaining({ body: "Need approval to run tests" }),
    );
    expect(machine.get).not.toHaveBeenCalledWith(
      "/api/features/11/pending-gate",
      expect.anything(),
    );
  });
});

describe("notifyStatus and eventKey", () => {
  it("tells nothing for a turn that starts or keeps working", () => {
    expect(notifyStatus(transition({ prevStatus: "idle", nextStatus: "agent" }))).toBeNull();
    expect(
      notifyStatus(
        transition({ prevStatus: "question", nextStatus: "question", prevRequestId: "req-1" }),
      ),
    ).toBeNull();
    expect(notifyStatus(transition({ prevStatus: undefined, nextStatus: "idle" }))).toBeNull();
  });

  it("keys a gate by its request and a turn end by its start", () => {
    expect(eventKey(NODE, transition({}), "needs_input")).toBe("node-b:1:gate:req-1");
    expect(eventKey(NODE, transition({ requestId: null }), "needs_input")).toBe(
      "node-b:1:gate:turn:1000",
    );
    expect(eventKey(NODE, transition({}), "completed")).toBe("node-b:1:end:turn:1000");
  });
});

describe("isWatchingRemoteConversation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setHash("");
  });

  it("needs focus and that conversation's route", () => {
    setHash(`#/machines/${NODE}/conversations/${UUID}?tab=agent`);
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    expect(isWatchingRemoteConversation(NODE, UUID)).toBe(false);

    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    expect(isWatchingRemoteConversation(NODE, UUID)).toBe(true);
    expect(isWatchingRemoteConversation("node-c", UUID)).toBe(false);
  });
});
