import path from "node:path";
import { pathToFileURL } from "node:url";
import { uiI18n } from "@/lib/i18n/ui";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_NOTCH_PREFS,
  type NotchBridge,
  type NotchPrefs,
  type NotchPrimaryStyle,
  type NotchNotification,
  type NotchSnapshot,
} from "@/shared/notch";
import { readCssRules } from "@/test/css-rules";
import { notchAgent as agent } from "./notch-fixtures";
import { NotchIsland } from "./NotchIsland";

interface BridgeHandles {
  bridge: NotchBridge;
  notify: (notification: NotchNotification) => void;
  hover: (hovering: boolean) => void;
  snapshot: (snapshot: NotchSnapshot) => void;
  snoozed: (until: number | null) => void;
  visible: (visible: boolean) => void;
  updateLocale: (locale: string) => void;
}

function installBridge(
  prefs: NotchPrefs,
  hardware = true,
  agents = [agent(1, "question"), agent(2, "running")],
  snoozedUntil: number | null = null,
): NotchBridge & BridgeHandles {
  const off = () => () => {};
  let notify: (notification: NotchNotification) => void = () => {};
  let hover: (hovering: boolean) => void = () => {};
  let snapshot: (next: NotchSnapshot) => void = () => {};
  let updateLocale: (locale: string) => void = () => {};
  let visible: (next: boolean) => void = () => {};
  let snoozed: (until: number | null) => void = () => {};
  const bridge: NotchBridge = {
    ready: () =>
      Promise.resolve({
        geometry: {
          notchWidth: 200,
          compactWidth: 400,
          notchHeight: 32,
          hardware,
          windowWidth: 720,
          windowHeight: 620,
        },
        snapshot: { agents },
        prefs,
        locale: "en",
        visible: true,
        snoozedUntil,
      }),
    setHotRect: vi.fn(() => Promise.resolve()),
    openFeature: vi.fn(() => Promise.resolve()),
    dismiss: vi.fn(() => Promise.resolve()),
    collapse: vi.fn(() => Promise.resolve()),
    snooze: vi.fn(() => Promise.resolve()),
    onSnapshot: (cb) => {
      snapshot = cb;
      return () => {};
    },
    onNotification: (cb) => {
      notify = cb;
      return () => {};
    },
    onHover: (cb) => {
      hover = cb;
      return () => {};
    },
    onGeometry: off,
    onPrefs: off,
    onLocale: (cb) => {
      updateLocale = cb;
      return () => {};
    },
    onVisible: (cb) => {
      visible = cb;
      return () => {};
    },
    onSnooze: (cb) => {
      snoozed = cb;
      return () => {};
    },
  };
  const handles = {
    ...bridge,
    bridge,
    notify: (n: NotchNotification) => notify(n),
    hover: (h: boolean) => hover(h),
    snapshot: (next: NotchSnapshot) => snapshot(next),
    updateLocale: (locale: string) => updateLocale(locale),
    snoozed: (until: number | null) => snoozed(until),
    visible: (next: boolean) => visible(next),
  };
  window.cadencrNotch = handles;
  return handles;
}

async function renderCompactLayer(prefs: NotchPrefs, hardware = true): Promise<HTMLElement> {
  installBridge(prefs, hardware);
  const { container } = render(<NotchIsland />);
  await waitFor(() =>
    expect(container.querySelector('.island[data-mode="compact"]')).not.toBeNull(),
  );
  const layer = container.querySelector<HTMLElement>('.layer[data-active="true"]');
  if (!layer) throw new Error("No active layer");
  return layer;
}

afterEach(() => {
  // Before the bridge goes: unmounting first runs the effects still pending,
  // and they call it.
  cleanup();
  delete window.cadencrNotch;
  vi.useRealTimers();
});

it("changes the language of an active peek while preserving agent content and its DOM", async () => {
  uiI18n.addResource("fr", "ui", "notch.peek.done", "Terminé");
  try {
    const handles = installBridge(DEFAULT_NOTCH_PREFS);
    handles.ready = async () => ({ ...(await handles.bridge.ready()), locale: "fr-CA" });
    const { container } = render(<NotchIsland />);
    await waitFor(() => {
      expect(uiI18n.language).toBe("fr-CA");
      expect(container.querySelector(".island")).not.toBeNull();
    });
    act(() =>
      handles.notify({
        id: "live-locale",
        featureId: 7,
        projectId: 1,
        status: "completed",
        title: "Original conversation title",
        body: "Original agent message",
      }),
    );
    await screen.findByText("Terminé");
    const title = screen.getByText("Original conversation title");
    const message = screen.getByText("Original agent message");

    act(() => handles.updateLocale("en-GB"));

    await screen.findByText("Done");
    expect(uiI18n.language).toBe("en-GB");
    expect(screen.getByText("Original conversation title")).toBe(title);
    expect(screen.getByText("Original agent message")).toBe(message);
  } finally {
    uiI18n.removeResourceBundle("fr", "ui");
    await act(async () => {
      await uiI18n.changeLanguage("en");
    });
  }
});

it("keeps the newest locale when the ready reply arrives late", async () => {
  const handles = installBridge(DEFAULT_NOTCH_PREFS);
  const ready = Promise.withResolvers<Awaited<ReturnType<NotchBridge["ready"]>>>();
  handles.ready = () => ready.promise;
  const { container } = render(<NotchIsland />);
  try {
    act(() => handles.updateLocale("fr-CA"));
    ready.resolve(await handles.bridge.ready());
    await waitFor(() => expect(container.querySelector(".island")).not.toBeNull());
    expect(uiI18n.language).toBe("fr-CA");
  } finally {
    await act(async () => {
      await uiI18n.changeLanguage("en");
    });
  }
});

it("updates active panel row copy without changing the provider's label", async () => {
  uiI18n.addResource("fr", "ui", "notch.row.waitingApproval", "En attente de votre accord");
  uiI18n.addResource("fr", "ui", "notch.tile.needsPermission", "Autorisation nécessaire");
  try {
    const handles = installBridge(DEFAULT_NOTCH_PREFS, true, [
      { ...agent(1, "question"), providerLabel: "Provider-owned label" },
    ]);
    const { container } = render(<NotchIsland />);
    await waitFor(() => expect(container.querySelector(".island")).not.toBeNull());
    act(() => handles.hover(true));
    await screen.findByText("Waiting for your approval");
    const tile = screen.getByTitle("Provider-owned label");

    act(() => handles.updateLocale("fr-CA"));

    await screen.findByText("En attente de votre accord");
    expect(screen.getByTitle("Provider-owned label")).toBe(tile);
    expect(screen.getByLabelText("Autorisation nécessaire")).toBeInTheDocument();
  } finally {
    uiI18n.removeResourceBundle("fr", "ui");
    await act(async () => {
      await uiI18n.changeLanguage("en");
    });
  }
});

describe("NotchIsland compact ears", () => {
  it("shows the plain logo and still status dots with Always animate off", async () => {
    const layer = await renderCompactLayer(DEFAULT_NOTCH_PREFS);

    expect(layer.querySelector(".orb")?.getAttribute("data-state")).toBe("logo");
    expect(layer.querySelector(".compact-dots")?.getAttribute("data-still")).toBe("true");
    expect(
      [...layer.querySelectorAll(".compact-dot")].map((dot) => dot.getAttribute("data-status")),
    ).toEqual(["question", "running"]);
  });

  it("shows the aggregate status orb with Always animate on", async () => {
    const layer = await renderCompactLayer({ ...DEFAULT_NOTCH_PREFS, alwaysAnimate: true });

    expect(layer.querySelector(".orb")?.getAttribute("data-state")).toBe("question");
    expect(layer.querySelector(".compact-dots")?.getAttribute("data-still")).toBe("false");
  });

  it("replaces virtual compact ears with an 8px strip and a matching pointer region", async () => {
    const layer = await renderCompactLayer(DEFAULT_NOTCH_PREFS, false);
    const island = layer.closest<HTMLElement>(".island");
    expect(island?.style.getPropertyValue("--ih")).toBe("8px");
    expect(island?.style.getPropertyValue("--ir")).toBe("4px");
    expect(layer.querySelector(".orb")).toBeNull();
    expect(layer.querySelector(".compact-dots")).toBeNull();
    expect(layer.querySelector(".activity-strip")?.getAttribute("data-still")).toBe("true");
    expect(layer.querySelectorAll(".activity-logo-point")).toHaveLength(3);
    expect(
      [...layer.querySelectorAll(".activity-segment")].map((segment) =>
        segment.getAttribute("data-status"),
      ),
    ).toEqual(["question", "running"]);
    expect(window.cadencrNotch?.setHotRect).toHaveBeenLastCalledWith({
      x: 260,
      y: 0,
      width: 200,
      height: 8,
    });
  });

  it.each([
    ["strip_4", false],
    ["strip_8", false],
    ["builtin", false],
    ["builtin", true],
  ] as const)(
    "tucks %s status away without ambient agents on hardware=%s",
    async (primaryStyle, hardware) => {
      installBridge({ ...DEFAULT_NOTCH_PREFS, primaryStyle }, hardware, []);
      const { container } = render(<NotchIsland />);
      await waitFor(() => expect(container.querySelector(".island")).not.toBeNull());
      const island = container.querySelector<HTMLElement>(".island");
      expect(island?.dataset.mode).toBe("idle");
      expect(island?.dataset.hidden).toBe(String(!hardware));
      expect(container.querySelector('.layer[data-active="true"]')).toBeNull();
      if (hardware) {
        expect(island?.style.getPropertyValue("--iw")).toBe("200px");
        expect(island?.style.getPropertyValue("--ih")).toBe("32px");
      }
    },
  );

  it.each([
    ["strip_4", 4, 2, 200],
    ["strip_8", 8, 4, 200],
    ["builtin", 32, 13, 312],
  ] as const)(
    "renders primary style %s at its own size",
    async (primaryStyle, height, radius, width) => {
      const layer = await renderCompactLayer({ ...DEFAULT_NOTCH_PREFS, primaryStyle }, false);
      const island = layer.closest<HTMLElement>(".island");
      expect(island?.style.getPropertyValue("--ih")).toBe(`${height}px`);
      expect(island?.style.getPropertyValue("--ir")).toBe(`${radius}px`);
      expect(island?.style.getPropertyValue("--iw")).toBe(`${width}px`);
      expect(island?.dataset.hardware).toBe("false");
      expect(layer.querySelector(".orb") != null).toBe(primaryStyle === "builtin");
      expect(layer.querySelector(".activity-strip") != null).toBe(primaryStyle !== "builtin");
    },
  );

  it.each(["none", "strip_4", "strip_8", "builtin"] as const)(
    "keeps hardware geometry and content unchanged with primary style %s",
    async (primaryStyle) => {
      const layer = await renderCompactLayer({ ...DEFAULT_NOTCH_PREFS, primaryStyle });
      const island = layer.closest<HTMLElement>(".island");
      expect(island?.style.getPropertyValue("--ih")).toBe("32px");
      expect(island?.style.getPropertyValue("--iw")).toBe("312px");
      expect(layer.querySelector(".orb")).not.toBeNull();
      expect(layer.querySelector(".activity-strip")).toBeNull();
    },
  );

  it("hides primary status and clears the pointer region even when a panel was open", async () => {
    const bridge = installBridge(DEFAULT_NOTCH_PREFS, false);
    let hover: Parameters<NotchBridge["onHover"]>[0] | undefined;
    let prefs: Parameters<NotchBridge["onPrefs"]>[0] | undefined;
    bridge.onHover = (callback) => {
      hover = callback;
      return () => {};
    };
    bridge.onPrefs = (callback) => {
      prefs = callback;
      return () => {};
    };
    const { container } = render(<NotchIsland />);
    await waitFor(() => expect(container.querySelector(".activity-strip")).not.toBeNull());
    act(() => hover?.(true));
    await waitFor(() =>
      expect(container.querySelector(".island")?.getAttribute("data-mode")).toBe("expanded"),
    );
    act(() => prefs?.({ ...DEFAULT_NOTCH_PREFS, primaryStyle: "none" }));
    expect(container.querySelector(".island")?.getAttribute("data-hidden")).toBe("true");
    expect(container.querySelector(".island")?.getAttribute("data-mode")).toBe("idle");
    expect(container.querySelector(".activity-strip")).toBeNull();
    expect(bridge.setHotRect).toHaveBeenLastCalledWith({ x: 360, y: 0, width: 0, height: 0 });
  });

  it("honors Always on off for the virtual strip", async () => {
    installBridge({ ...DEFAULT_NOTCH_PREFS, alwaysOn: false }, false);
    const { container } = render(<NotchIsland />);
    await waitFor(() => expect(container.querySelector(".island")).not.toBeNull());
    expect(container.querySelector(".island")?.getAttribute("data-mode")).toBe("idle");
    expect(container.querySelector(".island")?.getAttribute("data-hidden")).toBe("true");
  });

  it("updates the three-point mark as unread replies give way to work or waiting", async () => {
    const done = { ...agent(1, "done"), unread: true };
    const bridge = installBridge(DEFAULT_NOTCH_PREFS, false, [done]);
    let snapshot: Parameters<NotchBridge["onSnapshot"]>[0] | undefined;
    bridge.onSnapshot = (callback) => {
      snapshot = callback;
      return () => {};
    };
    const { container } = render(<NotchIsland />);
    const logo = () => container.querySelector(".activity-logo");
    await waitFor(() => expect(logo()?.getAttribute("data-state")).toBe("done"));
    expect(logo()?.querySelectorAll(".activity-logo-point")).toHaveLength(3);

    act(() => snapshot?.({ agents: [done, agent(2, "running")] }));
    expect(logo()?.getAttribute("data-state")).toBe("running");
    act(() => snapshot?.({ agents: [done, agent(2, "question")] }));
    expect(logo()?.getAttribute("data-state")).toBe("question");
    act(() => snapshot?.({ agents: [done] }));
    expect(logo()?.getAttribute("data-state")).toBe("done");
    act(() => snapshot?.({ agents: [{ ...done, unread: false }] }));
    expect(logo()?.getAttribute("data-state")).toBe("idle");
    expect(container.querySelector(".island")?.getAttribute("data-mode")).toBe("idle");
    expect(container.querySelector(".island")?.getAttribute("data-hidden")).toBe("true");
    act(() => snapshot?.({ agents: [agent(2, "running")] }));
    expect(container.querySelector(".island")?.getAttribute("data-mode")).toBe("compact");
    expect(container.querySelector(".island")?.getAttribute("data-hidden")).toBe("false");
  });

  it("shows every ambient agent as a segment while excluding read replies", async () => {
    const agents = Array.from({ length: 24 }, (_, index) => agent(index + 1, "running"));
    agents[0] = agent(1, "done");
    agents[1] = { ...agent(2, "done"), unread: true };
    agents[2] = { ...agent(3, "question"), pendingKind: "question" };
    installBridge({ ...DEFAULT_NOTCH_PREFS, alwaysAnimate: true }, false, agents);
    const { container } = render(<NotchIsland />);
    await waitFor(() => expect(container.querySelector(".activity-segment")).not.toBeNull());
    expect(container.querySelectorAll(".activity-segment")).toHaveLength(23);
    expect(container.querySelector(".activity-strip")?.getAttribute("data-still")).toBe("false");
    expect(container.querySelector('.activity-segment[data-kind="question"]')).not.toBeNull();
    const width = Number.parseFloat(
      container.querySelector<HTMLElement>(".island")?.style.getPropertyValue("--iw") ?? "",
    );
    expect(width).toBe(200);
  });

  it.each([
    ["strip_4", 9, 9, 0],
    ["strip_4", 10, 7, 3],
    ["strip_4", 24, 6, 18],
    ["strip_8", 9, 9, 0],
    ["strip_8", 10, 7, 3],
    ["strip_8", 24, 6, 18],
  ] as const)(
    "keeps urgent dots visible in a narrow %s strip with %i sessions",
    async (primaryStyle, count, visible, extra) => {
      const agents = Array.from({ length: count }, (_, index) => agent(index + 1, "running"));
      agents[0] = agent(1, "question");
      agents[1] = { ...agent(2, "question"), pendingKind: "question" };
      agents[2] = { ...agent(3, "done"), unread: true };
      const bridge = installBridge({ ...DEFAULT_NOTCH_PREFS, primaryStyle }, false, agents);
      const ready = bridge.ready;
      bridge.ready = async () => {
        const state = await ready();
        if (!state.geometry) throw new Error("Missing test geometry");
        return { ...state, geometry: { ...state.geometry, compactWidth: 184 } };
      };
      const { container } = render(<NotchIsland />);
      await waitFor(() => expect(container.querySelector(".activity-strip")).not.toBeNull());
      const dots = [...container.querySelectorAll(".activity-segment")];
      expect(dots).toHaveLength(visible);
      expect(dots.slice(0, 3).map((dot) => dot.getAttribute("data-status"))).toEqual([
        "question",
        "question",
        "done",
      ]);
      expect(dots[0]?.getAttribute("data-kind")).toBe("permission");
      expect(dots[1]?.getAttribute("data-kind")).toBe("question");
      expect(container.querySelector(".activity-count")?.textContent ?? null).toBe(
        extra > 0 ? `+${extra}` : null,
      );
    },
  );

  it.each<NotchPrimaryStyle>(["none", "strip_4", "strip_8", "builtin"])(
    "keeps notification peeks at their existing size with primary style %s",
    async (primaryStyle) => {
      const bridge = installBridge({ ...DEFAULT_NOTCH_PREFS, primaryStyle }, false, []);
      let notify: ((notification: NotchNotification) => void) | undefined;
      bridge.onNotification = (callback) => {
        notify = callback;
        return () => {};
      };
      const { container } = render(<NotchIsland />);
      await waitFor(() => expect(container.querySelector(".island")).not.toBeNull());
      act(() =>
        notify?.({
          id: "test",
          featureId: null,
          projectId: null,
          status: "completed",
          title: "Your agent finished",
          body: "A finished reply",
        }),
      );
      await waitFor(() =>
        expect(container.querySelector('.island[data-mode="peek"]')).not.toBeNull(),
      );
      const layer = container.querySelector<HTMLElement>('.layer[data-active="true"]');
      expect(layer?.querySelector(".ears")?.getAttribute("style")).toContain("height: 32px");
      expect(layer?.querySelector(".peek-title")?.textContent).toBe("Your agent finished");
      expect(layer?.querySelector(".activity-strip")).toBeNull();
      expect(bridge.setHotRect).toHaveBeenLastCalledWith(expect.objectContaining({ width: 460 }));
    },
  );

  it("keeps the expanded virtual panel and its pointer slack on hover", async () => {
    const bridge = installBridge(DEFAULT_NOTCH_PREFS, false);
    let hover: ((hovering: boolean) => void) | undefined;
    bridge.onHover = (callback) => {
      hover = callback;
      return () => {};
    };
    const { container } = render(<NotchIsland />);
    await waitFor(() => expect(container.querySelector(".activity-strip")).not.toBeNull());
    act(() => hover?.(true));
    await waitFor(() =>
      expect(container.querySelector('.island[data-mode="expanded"]')).not.toBeNull(),
    );
    const layer = container.querySelector<HTMLElement>('.layer[data-active="true"]');
    expect(layer?.querySelector(".panel-list")).not.toBeNull();
    expect(layer?.querySelector(".ears")?.getAttribute("style")).toContain("height: 32px");
    expect(layer?.querySelector(".activity-strip")).toBeNull();
  });
});

const mode = (container: HTMLElement) =>
  container.querySelector(".island")?.getAttribute("data-mode");
const island = (container: HTMLElement): HTMLElement => {
  const element = container.querySelector<HTMLElement>(".island");
  if (!element) throw new Error("No island");
  return element;
};
/** Lets pending bridge promises settle, so a late extra call would show. */
const flush = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

const finished: NotchNotification = {
  id: "n1",
  featureId: 1,
  projectId: 1,
  status: "completed",
  title: "Agent finished",
  body: "",
};
const permission: NotchNotification = {
  id: "ask-1",
  featureId: 1,
  projectId: 1,
  status: "needs_input",
  title: "Agent needs approval",
  body: "",
};

type Rendered = BridgeHandles & NotchBridge & { container: HTMLElement };

/** A notification peeking out of the compact island. */
async function peeking(
  notification = finished,
  agents?: Parameters<typeof installBridge>[2],
): Promise<Rendered> {
  const handles = installBridge(DEFAULT_NOTCH_PREFS, true, agents);
  const { container } = render(<NotchIsland />);
  await waitFor(() => expect(mode(container)).toBe("compact"));
  act(() => handles.notify(notification));
  expect(mode(container)).toBe("peek");
  return Object.assign(handles, { container });
}

/** The same, with the pointer resting on it. */
async function heldPeek(
  notification = finished,
  agents?: Parameters<typeof installBridge>[2],
): Promise<Rendered> {
  const handles = await peeking(notification, agents);
  act(() => handles.hover(true));
  await screen.findByRole("button", { name: "Close" });
  return handles;
}

describe("NotchIsland while nobody can see it", () => {
  it("pauses every animation under it", () => {
    const css = readCssRules(pathToFileURL(path.join(__dirname, "notch.css")));
    const paused = css.find(({ body }) => body === "animation-play-state: paused !important;");
    expect(paused?.selector).toContain('.island[data-unseen="true"] *');
  });

  it("does not announce as done an agent that went back to work meanwhile", async () => {
    const handles = installBridge(DEFAULT_NOTCH_PREFS);
    const { container } = render(<NotchIsland />);
    await waitFor(() => expect(mode(container)).toBe("compact"));
    act(() => handles.visible(false));
    act(() => handles.notify(finished));
    expect(mode(container)).toBe("peek");
    act(() => handles.snapshot({ agents: [agent(1, "running")] }));
    expect(mode(container)).toBe("peek");
    act(() => handles.visible(true));
    expect(mode(container)).toBe("compact");
  });

  it("holds its loops, and keeps a peek's full countdown for the moment someone looks", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const handles = installBridge(DEFAULT_NOTCH_PREFS);
    const { container } = render(<NotchIsland />);
    await waitFor(() => expect(mode(container)).toBe("compact"));
    expect(island(container).getAttribute("data-unseen")).toBe("false");

    act(() => handles.visible(false));
    act(() => handles.notify(finished));
    act(() => vi.advanceTimersByTime(10 * 60_000));
    expect(island(container).getAttribute("data-unseen")).toBe("true");
    expect(mode(container)).toBe("peek");
    // Waiting is not being held: the pointer's controls stay away.
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();

    act(() => handles.visible(true));
    act(() => vi.advanceTimersByTime(3_000));
    expect(mode(container)).toBe("peek");
    act(() => vi.advanceTimersByTime(60_000));
    expect(mode(container)).toBe("compact");
  });
});

describe("NotchIsland snooze and close", () => {
  it("tucks the compact ears away while snoozed, and brings them back once it ends", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    installBridge(DEFAULT_NOTCH_PREFS, true, undefined, Date.now() + 60_000);
    const { container } = render(<NotchIsland />);
    await waitFor(() => expect(mode(container)).toBe("idle"));

    act(() => vi.advanceTimersByTime(60_000));

    expect(mode(container)).toBe("compact");
  });

  it.each(["strip_4", "strip_8", "builtin"] as const)(
    "honors snooze and resume in primary style %s",
    async (primaryStyle) => {
      const handles = installBridge({ ...DEFAULT_NOTCH_PREFS, primaryStyle }, false);
      const { container } = render(<NotchIsland />);
      await waitFor(() => expect(mode(container)).toBe("compact"));
      act(() => handles.snoozed(Date.now() + 60_000));
      expect(mode(container)).toBe("idle");
      expect(container.querySelector(".island")?.getAttribute("data-hidden")).toBe("true");
      act(() => handles.snoozed(null));
      expect(mode(container)).toBe("compact");
    },
  );

  it.each([
    ["its close button", () => fireEvent.click(screen.getByRole("button", { name: "Close" }))],
    ["a swipe up", (container: HTMLElement) => fireEvent.wheel(island(container), { deltaY: 80 })],
  ])("closes a held peek with %s, without opening its conversation", async (_, close) => {
    const { bridge, container } = await heldPeek();

    close(container);
    await flush();

    expect(bridge.collapse).toHaveBeenCalledTimes(1);
    expect(bridge.openFeature).not.toHaveBeenCalled();
    expect(screen.queryByText("Agent finished")).toBeNull();
  });

  it("opens the conversation from the rest of the peek", async () => {
    const { bridge } = await heldPeek();

    fireEvent.click(screen.getByRole("button", { name: "Open Agent finished" }));

    expect(bridge.openFeature).toHaveBeenCalledWith({ featureId: 1, projectId: 1 });
  });

  it("snoozes from a held peek, which main's snooze push then drops", async () => {
    const { bridge, snoozed, container } = await heldPeek();

    fireEvent.click(screen.getByRole("button", { name: "30m" }));
    expect(bridge.snooze).toHaveBeenCalledWith(30);
    expect(bridge.openFeature).not.toHaveBeenCalled();

    act(() => {
      snoozed(Date.now() + 30 * 60_000);
    });
    expect(screen.queryByText("Agent finished")).toBeNull();
    expect(mode(container)).not.toBe("compact");
  });
});

describe("NotchIsland answered gates", () => {
  const running = { agents: [agent(1, "running"), agent(2, "running")] };

  it("retracts a permission peek once the user answers it in the app", async () => {
    const { container, snapshot, bridge } = await peeking(permission);

    act(() => snapshot(running));

    expect(screen.queryByText("Agent needs approval")).toBeNull();
    expect(mode(container)).toBe("compact");
    expect(bridge.collapse).not.toHaveBeenCalled();
  });

  it("keeps the peek while its agent still waits, even as others change", async () => {
    const { container, snapshot } = await peeking(permission);

    act(() => snapshot({ agents: [agent(1, "question"), agent(2, "done")] }));

    expect(mode(container)).toBe("peek");
    expect(screen.getByText("Agent needs approval")).toBeInTheDocument();
  });

  it("keeps the peek through a snapshot that lost its agent", async () => {
    const { container, snapshot } = await peeking(permission);

    act(() => snapshot({ agents: [] }));

    expect(mode(container)).toBe("peek");
  });

  it("waits until the snapshot has shown the agent waiting before retracting", async () => {
    const { container, snapshot } = await peeking(permission, [agent(1, "running")]);

    act(() => snapshot({ agents: [agent(1, "running")] }));
    expect(mode(container)).toBe("peek");
    act(() => snapshot({ agents: [agent(1, "question")] }));
    act(() => snapshot({ agents: [agent(1, "running")] }));

    expect(mode(container)).toBe("compact");
  });

  it("closes the island once when the peek under the pointer is answered", async () => {
    const { container, snapshot, bridge } = await heldPeek(permission);

    act(() => snapshot(running));
    await flush();

    expect(screen.queryByText("Agent needs approval")).toBeNull();
    expect(mode(container)).not.toBe("expanded");
    expect(bridge.collapse).toHaveBeenCalledTimes(1);
  });

  it("closes a held request its agent shows no wait for only once", async () => {
    const { bridge } = await heldPeek(permission, [agent(1, "running")]);

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await flush();

    expect(bridge.collapse).toHaveBeenCalledTimes(1);
  });

  it("shows why opening a held request failed instead of closing", async () => {
    const handles = await heldPeek(permission, [agent(1, "running")]);
    handles.openFeature = vi.fn(() => Promise.reject(new Error("The Cadencr window is not open.")));

    fireEvent.click(screen.getByRole("button", { name: "Open Agent needs approval" }));

    expect(await screen.findByText("The Cadencr window is not open.")).toBeInTheDocument();
    expect(mode(handles.container)).toBe("expanded");
    expect(handles.collapse).not.toHaveBeenCalled();
  });

  it("leaves the list open when a replaced held request is answered later", async () => {
    const { container, notify, snapshot, bridge } = await heldPeek(permission);
    act(() => notify({ ...permission, id: "ask-1-again" }));
    expect(mode(container)).toBe("expanded");

    act(() => snapshot(running));
    await flush();

    expect(mode(container)).toBe("expanded");
    expect(bridge.collapse).not.toHaveBeenCalled();
  });
});

describe("NotchIsland swipe up to close", () => {
  async function openPanel(): Promise<BridgeHandles & { container: HTMLElement }> {
    const handles = installBridge(DEFAULT_NOTCH_PREFS);
    const { container } = render(<NotchIsland />);
    await waitFor(() => expect(mode(container)).toBe("compact"));
    act(() => handles.hover(true));
    await waitFor(() => expect(mode(container)).toBe("expanded"));
    return { ...handles, container };
  }

  it("folds the open panel back into the notch", async () => {
    const { container, bridge } = await openPanel();

    fireEvent.wheel(island(container), { deltaY: 30 });
    expect(bridge.collapse).not.toHaveBeenCalled();
    fireEvent.wheel(island(container), { deltaY: 30 });

    expect(bridge.collapse).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a pull down", { deltaY: -200 }],
    ["a sideways swipe", { deltaX: 200, deltaY: 40 }],
  ])("ignores %s", async (_, wheel) => {
    const { container, bridge } = await openPanel();

    fireEvent.wheel(island(container), wheel);
    fireEvent.wheel(island(container), wheel);

    expect(bridge.collapse).not.toHaveBeenCalled();
  });

  it("ignores a pinch", async () => {
    const { container, bridge } = await openPanel();

    // The test DOM drops `ctrlKey` from a wheel event's init.
    const pinch = createEvent.wheel(island(container), { deltaY: 200 });
    Object.defineProperty(pinch, "ctrlKey", { value: true });
    fireEvent(island(container), pinch);

    expect(bridge.collapse).not.toHaveBeenCalled();
  });

  it("scrolls a long agent list instead of closing", async () => {
    const { container, bridge } = await openPanel();
    const list = container.querySelector<HTMLElement>('.layer[data-active="true"] .panel-list');
    if (!list) throw new Error("No panel list");
    list.style.overflowY = "auto";
    Object.defineProperties(list, {
      scrollHeight: { value: 600 },
      clientHeight: { value: 452 },
      scrollTop: { value: 0 },
    });

    fireEvent.wheel(list, { deltaY: 200 });
    fireEvent.wheel(list, { deltaY: 200 });

    expect(bridge.collapse).not.toHaveBeenCalled();
  });

  it("does nothing while the island is closed", async () => {
    const handles = installBridge(DEFAULT_NOTCH_PREFS);
    const { container } = render(<NotchIsland />);
    await waitFor(() => expect(mode(container)).toBe("compact"));

    fireEvent.wheel(island(container), { deltaY: 200 });

    expect(handles.bridge.collapse).not.toHaveBeenCalled();
  });

  it("never dismisses a peek that pops up under a scroll already under way", async () => {
    const { container, hover, bridge } = await peeking();

    act(() => hover(true));
    fireEvent.wheel(island(container), { deltaY: 200 });
    fireEvent.wheel(island(container), { deltaY: 200 });

    expect(bridge.collapse).not.toHaveBeenCalled();
    expect(screen.getByText("Agent finished")).toBeInTheDocument();
  });
});
