import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { useGuideStore } from "@/stores/guide-store";
import {
  createWorkspaceActivity,
  WorkspaceActivityProvider,
} from "../workspace-pool/workspace-activity";
import { LaunchManifest } from "./LaunchManifest";

vi.mock("@/api/generated", () => ({ useGetProjectSettings: () => ({ data: undefined }) }));
vi.mock("../agent-session/WorktreeChip", () => ({ WorktreeChip: () => null }));

const moments = () => useGuideStore.getState().moments;

function manifest({ active = true, inPane = false, enableShortcuts = true } = {}) {
  return (
    <WorkspaceActivityProvider value={createWorkspaceActivity(active)}>
      <div {...(inPane && { "data-agent-pane": 1 })}>
        <LaunchManifest
          worktreeProjectId={1}
          worktreeMode="on_branch"
          enableShortcuts={enableShortcuts}
        />
      </div>
    </WorkspaceActivityProvider>
  );
}

beforeEach(() => useGuideStore.setState({ playing: null, moments: [] }));

describe("LaunchManifest and the worktree guide", () => {
  it("says the concept is on screen while it is", () => {
    const { unmount } = render(manifest());
    expect(moments()).toEqual(["worktrees"]);
    unmount();
    expect(moments()).toEqual([]);
  });

  it.each([
    ["in a hidden workspace", { active: false }],
    ["in a pane of the Agents page", { inPane: true }],
    ["in the schedule editor", { enableShortcuts: false }],
  ])("says nothing %s", (_name, options) => {
    render(manifest(options));
    expect(moments()).toEqual([]);
  });
});
