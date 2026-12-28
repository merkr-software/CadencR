import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";
import { useGuideStore } from "@/stores/guide-store";
import {
  createWorkspaceActivity,
  WorkspaceActivityProvider,
} from "../workspace-pool/workspace-activity";
import { GuideMoment } from "./GuideMoment";

let report: (isIntersecting: boolean) => void = () => {};
const moments = () => useGuideStore.getState().moments;
const show = (isInView: boolean) => act(() => report(isInView));

function view(pane = {}) {
  return render(
    <WorkspaceActivityProvider value={createWorkspaceActivity(true)}>
      <div {...pane}>
        <GuideMoment id="browser" />
      </div>
    </WorkspaceActivityProvider>,
  );
}

beforeEach(() => {
  useGuideStore.setState({ playing: null, moments: [] });
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element): void {
        report = (isIntersecting) =>
          this.callback([{ isIntersecting, target } as IntersectionObserverEntry], this as never);
      }
      unobserve(): void {}
      disconnect(): void {}
    },
  );
});

afterEach(() => vi.unstubAllGlobals());

describe("GuideMoment", () => {
  it("says its concept is there only while its tab shows", () => {
    const { unmount } = view();
    expect(moments()).toEqual([]);
    show(true);
    expect(moments()).toEqual(["browser"]);
    show(false);
    expect(moments()).toEqual([]);
    show(true);
    unmount();
    expect(moments()).toEqual([]);
  });

  it("says nothing in a pane of the Agents page", () => {
    view({ "data-agent-pane": 1 });
    show(true);
    expect(moments()).toEqual([]);
  });
});
