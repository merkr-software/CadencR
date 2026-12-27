import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Feature, Project } from "@/api/generated";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { createSessionEntry, type SessionEntry } from "@/stores/ws-session-types";
import { render, screen } from "@/test-utils";
import { AgentPaneTitle } from "./AgentPaneHeader";

const settings = vi.hoisted(() => ({ saved: {} as Record<string, string> }));
vi.mock("@/api/generated", async (original) => ({
  ...(await original<typeof import("@/api/generated")>()),
  useGetFeatureSettings: () => ({
    data: Object.entries(settings.saved).map(([key, value]) => ({ key, value })),
  }),
}));
vi.mock("@/components/ProjectBadge", () => ({ ProjectBadge: () => null }));

const FAILED = "Git worktree setup failed";
const PREPARING = "Preparing isolated Git worktree";

function setSession(patch: Partial<SessionEntry> | null): void {
  useWsSessionStore.setState({
    sessions: patch ? { "ws-feature-7": { ...createSessionEntry(), ...patch } } : {},
  });
}

function renderTitle(atRest = false): void {
  const feature = { id: 7, title: "Checkout", project_id: 1, is_pinned: false } as Feature;
  const project = { id: 1, name: "Shop", path: "/shop" } as Project;
  render(<AgentPaneTitle feature={feature} project={project} atRest={atRest} />);
}

describe("AgentPaneTitle's worktree mark", () => {
  beforeEach(() => {
    settings.saved = {};
    setSession(null);
  });

  it.each(["setup_error", "create_error"] as const)("tells a live %s", (worktreeStatus) => {
    setSession({ worktreeStatus });
    renderTitle();
    expect(screen.getByRole("img", { name: FAILED })).toBeInTheDocument();
  });

  it("still tells a failed setup after a reload, when only the settings know it", () => {
    settings.saved = { worktree_setup_step: "setup_error", worktree_path: "/shop-7" };
    setSession({ worktreeStatus: "idle" });
    renderTitle();
    expect(screen.getByRole("img", { name: FAILED })).toBeInTheDocument();
  });

  it("follows the session over what was saved before", () => {
    settings.saved = { worktree_setup_step: "setup_error" };
    setSession({ worktreeStatus: "setup_running" });
    renderTitle();
    expect(screen.getByRole("img", { name: PREPARING })).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: FAILED })).not.toBeInTheDocument();
  });

  it("waits for the conversation to be loaded", () => {
    settings.saved = { worktree_setup_step: "setup_error" };
    renderTitle(true);
    expect(screen.queryByRole("img", { name: FAILED })).not.toBeInTheDocument();
  });

  it("says nothing of a worktree that is ready", () => {
    settings.saved = { worktree_setup_step: "ready", worktree_path: "/shop-7" };
    renderTitle();
    expect(screen.queryByRole("img", { name: /worktree/i })).not.toBeInTheDocument();
  });
});
