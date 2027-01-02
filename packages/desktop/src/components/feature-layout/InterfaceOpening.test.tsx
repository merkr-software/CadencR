import { createRef, type ReactElement, type RefObject } from "react";
import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createWorkspaceActivity,
  type WorkspaceActivity,
  type WorkspaceActivityController,
} from "@/components/workspace-pool/workspace-activity";
import { flatLayoutState, type LayoutNode } from "@/stores/feature-layout-schema";
import { InterfaceOpening } from "./InterfaceOpening";

interface Played {
  element: HTMLElement;
  keyframes: Keyframe[];
  animation: Record<"pause" | "play" | "cancel", ReturnType<typeof vi.fn>>;
  finish: () => void;
}

let played: Played[] = [];
let frames: FrameRequestCallback[] = [];

function stubAnimate(this: HTMLElement, keyframes: Keyframe[]): Animation {
  const { promise: finished, resolve: finish } = Promise.withResolvers<void>();
  const animation = { pause: vi.fn(), play: vi.fn(), cancel: vi.fn(), finished };
  played.push({ element: this, keyframes, animation, finish });
  return animation as unknown as Animation;
}

/** The elements animated from `keyframe`, by their test id. */
function animatedFrom(keyframe: Keyframe): Array<string | undefined> {
  return played
    .filter(({ keyframes }) =>
      Object.entries(keyframe).every(([name, value]) => keyframes[0]?.[name] === value),
    )
    .map(({ element }) => element.dataset.testid);
}

const CLOSED = flatLayoutState().splitRoot;
const SPLIT: LayoutNode = { ...CLOSED };
const ON_SCREEN = createWorkspaceActivity(true);

function Tab({ kind, asleep = false }: { kind: string; asleep?: boolean }): ReactElement {
  return (
    <button
      data-feature-tab-kind={kind}
      data-testid={`tab-${kind}`}
      aria-selected={kind === "agent"}
      aria-disabled={asleep}
    >
      <svg />
      <span data-tab-label>{kind}</span>
    </button>
  );
}

function Pane({ id, tabs, asleep }: { id: string; tabs: string[]; asleep?: boolean }) {
  return (
    <div data-pane-frame data-testid={`frame-${id}`}>
      <div data-pane-id={id}>
        <div data-pane-tab-strip>
          {tabs.map((kind) => (
            <Tab key={kind} kind={kind} asleep={asleep && kind !== "agent"} />
          ))}
          <div data-pane-strip-tools>
            <i data-testid={`kept-${id}`} />
            {!asleep && <i data-testid={`new-${id}`} />}
          </div>
        </div>
        <div data-pane-body>
          <div data-testid={`body-${id}`} />
        </div>
      </div>
    </div>
  );
}

function Panel({ id, children }: { id: string; children: ReactElement }): ReactElement {
  return (
    <div data-slot="resizable-panel" data-testid={`panel-${id}`} style={{ flexGrow: 0.5 }}>
      <div>{children}</div>
    </div>
  );
}

/** Agent over Terminal, and Home | Git beside them. */
function Panes({ closed, split }: { closed: boolean; split: boolean }): ReactElement {
  if (closed || !split) {
    return <Pane id="root" tabs={["agent", "home", "git", "terminal"]} asleep={closed} />;
  }
  return (
    <div data-slot="resizable-panel-group">
      <Panel id="left">
        <div data-slot="resizable-panel-group">
          <Panel id="agent">
            <Pane id="root" tabs={["agent", "git"]} />
          </Panel>
          <Panel id="terminal">
            <Pane id="bottom" tabs={["terminal"]} />
          </Panel>
        </div>
      </Panel>
      <Panel id="home">
        <Pane id="side" tabs={["home"]} />
      </Panel>
    </div>
  );
}

interface ShellProps {
  closed: boolean;
  featureId?: number;
  nativePaneIds?: readonly string[];
  splitRoot?: LayoutNode;
  activity?: WorkspaceActivity;
  split?: boolean;
  shellRef: RefObject<HTMLDivElement | null>;
}

function Shell({
  closed,
  featureId = 1,
  nativePaneIds = [],
  splitRoot = closed ? CLOSED : SPLIT,
  activity = ON_SCREEN,
  split = true,
  shellRef,
}: ShellProps): ReactElement {
  return (
    <div ref={shellRef} data-testid="shell">
      <Panes closed={closed} split={split} />
      <InterfaceOpening
        shellRef={shellRef}
        featureId={featureId}
        closed={closed}
        splitRoot={splitRoot}
        agentPaneId="root"
        nativePaneIds={nativePaneIds}
        activity={activity}
      />
    </div>
  );
}

/** The opening waits for the renders that follow its commit. */
const settled = (): Promise<void> => Promise.resolve();

const overlay = (): Element | null => document.querySelector("[data-interface-opening]");

describe("InterfaceOpening", () => {
  beforeEach(() => {
    played = [];
    frames = [];
    HTMLElement.prototype.animate = stubAnimate as unknown as typeof HTMLElement.prototype.animate;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      frames.push(callback),
    );
    const rect = new DOMRect(0, 0, 400, 300);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(rect);
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([rect] as unknown as DOMRectList);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
    delete document.documentElement.dataset.animations;
  });

  it("opens every pane beside the agent's, outermost first, and wakes the tabs", async () => {
    const shellRef = createRef<HTMLDivElement>();
    const view = render(<Shell closed shellRef={shellRef} />);
    expect(played).toEqual([]);

    view.rerender(<Shell closed={false} shellRef={shellRef} />);
    await settled();

    expect(animatedFrom({ flexGrow: 0 })).toEqual(["panel-home", "panel-terminal"]);
    // The agent's side starts with the whole split.
    expect(animatedFrom({ flexGrow: 1 })).toEqual(["panel-left", "panel-agent"]);
    // Git stays and wakes in place; Home and Terminal hide behind their doubles.
    expect(animatedFrom({ opacity: 0.5 })).toContain("tab-git");
    expect(overlay()?.querySelectorAll("[data-opening-tab]")).toHaveLength(2);
    expect(animatedFrom({ opacity: 0 })).toEqual(
      expect.arrayContaining(["tab-home", "tab-terminal", "body-side", "body-bottom"]),
    );
    // Held both ways: the terminal's pane is widened by the split around it.
    expect(animatedFrom({ width: "400px", height: "300px" })).toEqual(["body-side", "body-bottom"]);
  });

  it("only wakes the tabs without a split, and leaves the controls already there", async () => {
    const shellRef = createRef<HTMLDivElement>();
    const view = render(<Shell closed split={false} shellRef={shellRef} />);
    view.rerender(<Shell closed={false} split={false} shellRef={shellRef} />);
    await settled();

    expect(animatedFrom({ opacity: 0.5 })).toEqual(["tab-home", "tab-git", "tab-terminal"]);
    expect(animatedFrom({ opacity: 0 })).toEqual(["new-root"]);
    expect(animatedFrom({ flexGrow: 0 })).toEqual([]);
  });

  it("starts two frames after the commit, held on its first frame until then", async () => {
    const shellRef = createRef<HTMLDivElement>();
    const view = render(<Shell closed shellRef={shellRef} />);
    view.rerender(<Shell closed={false} shellRef={shellRef} />);
    await settled();

    for (const { animation } of played) expect(animation.pause).toHaveBeenCalledTimes(1);
    frames.shift()?.(0);
    expect(played[0]?.animation.play).not.toHaveBeenCalled();
    frames.shift()?.(16);
    for (const { animation } of played) expect(animation.play).toHaveBeenCalledTimes(1);
  });

  it("leaves a pane with a native view in its place", async () => {
    const shellRef = createRef<HTMLDivElement>();
    const view = render(<Shell closed shellRef={shellRef} />);
    view.rerender(<Shell closed={false} nativePaneIds={["side"]} shellRef={shellRef} />);
    await settled();

    expect(animatedFrom({ flexGrow: 0 })).toEqual(["panel-terminal"]);
  });

  it("takes what it drew away once everything has played", async () => {
    const shellRef = createRef<HTMLDivElement>();
    const view = render(<Shell closed shellRef={shellRef} />);
    view.rerender(<Shell closed={false} shellRef={shellRef} />);
    await settled();
    frames.shift()?.(0);
    frames.shift()?.(16);
    expect(overlay()).not.toBeNull();

    for (const { finish } of played) finish();
    await vi.waitFor(() => expect(overlay()).toBeNull());
    for (const { animation } of played) expect(animation.cancel).toHaveBeenCalledTimes(1);
  });

  it("opens on what is arranged by the time it starts", async () => {
    const shellRef = createRef<HTMLDivElement>();
    const view = render(<Shell closed shellRef={shellRef} />);
    view.rerender(<Shell closed={false} shellRef={shellRef} />);
    view.rerender(<Shell closed={false} nativePaneIds={["side"]} shellRef={shellRef} />);
    await settled();

    expect(animatedFrom({ flexGrow: 0 })).toEqual(["panel-terminal"]);
  });

  it("plays nothing in a conversation that is not on screen", async () => {
    const shellRef = createRef<HTMLDivElement>();
    const activity = createWorkspaceActivity(false);
    const view = render(<Shell closed activity={activity} shellRef={shellRef} />);
    view.rerender(<Shell closed={false} activity={activity} shellRef={shellRef} />);
    await settled();

    expect(played).toEqual([]);
  });

  it("does not open what was left before it could start", async () => {
    const shellRef = createRef<HTMLDivElement>();
    const view = render(<Shell closed shellRef={shellRef} />);
    view.rerender(<Shell closed={false} shellRef={shellRef} />);
    view.unmount();
    await settled();

    expect(played).toEqual([]);
  });

  it("plays nothing with animations off, nor for another conversation", async () => {
    const shellRef = createRef<HTMLDivElement>();
    const view = render(<Shell closed shellRef={shellRef} />);
    view.rerender(<Shell closed={false} featureId={2} shellRef={shellRef} />);
    await settled();
    expect(played).toEqual([]);

    view.rerender(<Shell closed featureId={2} shellRef={shellRef} />);
    document.documentElement.dataset.animations = "off";
    view.rerender(<Shell closed={false} featureId={2} shellRef={shellRef} />);
    await settled();
    expect(played).toEqual([]);
    expect(overlay()).toBeNull();
  });

  it.each([
    ["a press", ({ shell }: EndArgs) => void fireEvent.pointerDown(shell)],
    ["another arrangement", ({ rerender }: EndArgs) => rerender({ splitRoot: { ...SPLIT } })],
    ["a pane found to be native", ({ rerender }: EndArgs) => rerender({ nativePaneIds: ["side"] })],
    ["another conversation", ({ activity }: EndArgs) => act(() => activity.set(false))],
    ["leaving", ({ unmount }: EndArgs) => unmount()],
  ])("ends at once on %s", async (_name, end) => {
    const shellRef = createRef<HTMLDivElement>();
    const activity = createWorkspaceActivity(true);
    const shell = (props: Partial<ShellProps>): ReactElement => (
      <Shell closed={false} activity={activity} shellRef={shellRef} {...props} />
    );
    const view = render(shell({ closed: true }));
    view.rerender(shell({}));
    await settled();
    expect(overlay()).not.toBeNull();

    end({
      activity,
      shell: view.getByTestId("shell"),
      rerender: (props) => view.rerender(shell(props)),
      unmount: view.unmount,
    });

    expect(overlay()).toBeNull();
    for (const { animation } of played) expect(animation.cancel).toHaveBeenCalledTimes(1);
  });
});

interface EndArgs {
  shell: HTMLElement;
  activity: WorkspaceActivityController;
  rerender: (props: Partial<ShellProps>) => void;
  unmount: () => void;
}
