import { Component, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@/test-utils";
import { preloadableChunk } from "@/components/lazy/lazy-chunk";
import { useGuideStore, type PlayingGuide } from "@/stores/guide-store";
import { GuideHost } from "./GuideHost";

type PlayerProps = { playing: PlayingGuide };

function StubPlayer({ playing }: PlayerProps): ReactElement {
  return <div role="dialog">Loaded {playing.id}</div>;
}

const chunkState = vi.hoisted(() => ({
  load: vi.fn<() => Promise<(props: PlayerProps) => ReactElement>>(),
  current: null as ReturnType<typeof preloadableChunk<PlayerProps>> | null,
}));

vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => false }));
vi.mock("./useAutoGuide", () => ({ useAutoGuide: () => undefined }));
vi.mock("@/components/lazy/guide-player-chunk", () => ({
  LazyGuidePlayer: (props: PlayerProps) => {
    if (!chunkState.current) throw new Error("chunk not initialized");
    const Comp = chunkState.current.Component;
    return <Comp {...props} />;
  },
  preloadGuidePlayer: () => {
    if (!chunkState.current) throw new Error("chunk not initialized");
    return chunkState.current.preload();
  },
}));

class OuterBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    return this.state.error ? <p>outer: {this.state.error.message}</p> : this.props.children;
  }
}

beforeEach(() => {
  chunkState.load.mockReset();
  chunkState.current = preloadableChunk(() => chunkState.load());
  useGuideStore.setState({ playing: null, moments: [], over: new Set() });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GuideHost chunk loading", () => {
  it("silently closes an automatic guide on chunk fetch failure and lets later loads succeed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    chunkState.load
      .mockRejectedValueOnce(new TypeError("Failed to fetch dynamically imported module: guide.js"))
      .mockResolvedValueOnce(StubPlayer);

    render(<GuideHost />);
    act(() => useGuideStore.getState().play("worktrees", "auto"));

    await vi.waitFor(() => {
      expect(useGuideStore.getState().playing).toBeNull();
    });
    expect(useGuideStore.getState().over.has("worktrees")).toBe(true);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(warn).toHaveBeenCalledTimes(1);

    // Once the connection returns, a subsequent guide loads cleanly without a page reload.
    act(() => useGuideStore.getState().play("agents-grids", "user"));
    expect(await screen.findByRole("dialog")).toHaveTextContent("Loaded agents-grids");
  });

  it("rethrows non-chunk module errors from an automatic guide to the outer boundary", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    chunkState.load.mockRejectedValueOnce(new ReferenceError("guide player bug"));

    render(
      <OuterBoundary>
        <GuideHost />
      </OuterBoundary>,
    );
    act(() => useGuideStore.getState().play("worktrees", "auto"));

    expect(await screen.findByText("outer: guide player bug")).toBeInTheDocument();
  });

  it("shows a dismissible overlay failure for a user-initiated guide", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    chunkState.load.mockRejectedValueOnce(
      new TypeError("Failed to fetch dynamically imported module: guide.js"),
    );

    const { user } = render(<GuideHost />);
    act(() => useGuideStore.getState().play("worktrees", "user"));

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t load Guide.");
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(useGuideStore.getState().playing).toBeNull();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("dismisses a failed user-initiated guide on Escape", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    chunkState.load.mockRejectedValueOnce(
      new TypeError("Failed to fetch dynamically imported module: guide.js"),
    );

    render(<GuideHost />);
    act(() => useGuideStore.getState().play("worktrees", "user"));

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t load Guide.");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(useGuideStore.getState().playing).toBeNull();
  });
});
