// @vitest-environment happy-dom
/**
 * A conversation of another machine has its own socket, outside the
 * registry's link: unpairing that machine must close it and fail what waits
 * to be sent; a new address or token must reconnect it through the new one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ socket: { url: "wss://10.0.0.5:5004/ws", protocol: "t1" } }));

vi.mock("@/lib/mesh/machine-registry", () => ({
  getMachineClient: () => ({
    socket: () => ({
      url: mocks.socket.url,
      protocols: [`cadencr-token.${mocks.socket.protocol}`],
    }),
  }),
  requireMachineClient: vi.fn(),
}));

const { useWsSessionStore, installSessionPresentationEffects } = await import("./ws-session-store");
const { emitMachineTransportChange } = await import("@/lib/mesh/machine-transport-events");

class MockWebSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];
  readyState = MockWebSocket.OPEN;
  sent: string[] = [];
  private listeners: Record<string, Array<(...args: unknown[]) => void>> = {};

  constructor(
    readonly url: string,
    readonly protocols?: string[],
  ) {
    MockWebSocket.instances.push(this);
    void Promise.resolve().then(() => this.fire("open"));
  }
  addEventListener(event: string, cb: (...args: unknown[]) => void): void {
    (this.listeners[event] ??= []).push(cb);
  }
  removeEventListener(): void {}
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = MockWebSocket.CLOSED;
  }
  fire(event: string): void {
    for (const cb of this.listeners[event] ?? []) cb({});
  }
}

const SESSION = "ws-remote-box-12";
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10));
let dispose: () => void;

beforeEach(() => {
  dispose = installSessionPresentationEffects({ onUserPromptDispatched: vi.fn() });
  MockWebSocket.instances = [];
  mocks.socket = { url: "wss://10.0.0.5:5004/ws", protocol: "t1" };
  useWsSessionStore.setState({ sessions: {} });
  vi.stubGlobal("WebSocket", MockWebSocket);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

afterEach(() => {
  dispose();
  const store = useWsSessionStore.getState();
  for (const sessionId of Object.keys(store.sessions)) store.release(sessionId);
  vi.restoreAllMocks();
});

describe("a machine's conversations follow its line", () => {
  it("unpaired: the socket closes and a waiting prompt fails, saying why", async () => {
    const store = useWsSessionStore.getState();
    store.connect(SESSION);
    await tick();
    const socket = MockWebSocket.instances[0];
    const delivery = store.deliverPrompt(SESSION, "hello").then(
      () => "delivered",
      (error: Error) => error.message,
    );

    emitMachineTransportChange("box", "unpaired");

    await expect(delivery).resolves.toMatch(/no longer paired/);
    expect(socket.readyState).toBe(MockWebSocket.CLOSED);
    expect(useWsSessionStore.getState().sessions[SESSION]).toBeUndefined();
    await expect(useWsSessionStore.getState().deliverPrompt(SESSION, "again")).rejects.toThrow();
  });

  it("leaves other machines' and this machine's conversations alone", async () => {
    const store = useWsSessionStore.getState();
    store.connect("ws-remote-mini-3");
    await tick();
    emitMachineTransportChange("box", "unpaired");
    expect(useWsSessionStore.getState().sessions["ws-remote-mini-3"]).toBeDefined();
    expect(MockWebSocket.instances[0].readyState).toBe(MockWebSocket.OPEN);
  });

  it("rebound: the conversation reconnects with the machine's new address and token", async () => {
    const store = useWsSessionStore.getState();
    store.connect(SESSION);
    await tick();
    const first = MockWebSocket.instances[0];
    mocks.socket = { url: "wss://10.0.0.9:5004/ws", protocol: "t2" };

    emitMachineTransportChange("box", "rebound");
    await tick();

    expect(first.readyState).toBe(MockWebSocket.CLOSED);
    const second = MockWebSocket.instances.at(-1);
    expect(second?.url).toBe("wss://10.0.0.9:5004/ws");
    expect(second?.protocols).toEqual(["cadencr-token.t2"]);
    expect(useWsSessionStore.getState().sessions[SESSION]).toBeDefined();
  });

  it("rebound: history that failed through the old address loads again", async () => {
    const store = useWsSessionStore.getState();
    store.connect(SESSION);
    await tick();
    const failed = { message: "Network Error", retrying: false };
    useWsSessionStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [SESSION]: {
          ...state.sessions[SESSION],
          historyLoadFailure: failed,
          persistedLoaded: true,
        },
      },
    }));

    emitMachineTransportChange("box", "rebound");

    const session = useWsSessionStore.getState().sessions[SESSION];
    expect(session?.persistedLoaded).toBe(false);
    expect(session?.historyLoadFailure?.retrying).toBe(true);
  });
});
