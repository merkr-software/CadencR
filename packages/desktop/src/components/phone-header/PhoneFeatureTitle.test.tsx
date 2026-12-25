import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import type { FeatureTitleProps } from "@/components/FeatureTitleMenu";
import { PhoneFeatureTitle } from "./PhoneFeatureTitle";

const mocks = vi.hoisted(() => ({ status: "idle" as "idle" | "agent" | "question" }));

vi.mock("@/stores/session-status-selectors", () => ({
  useFeatureStatus: () => ({ status: mocks.status, kind: null }),
}));
vi.mock("@/components/ProjectBadge", () => ({
  ProjectBadge: () => <span data-testid="project-badge" />,
}));

function renderTitle(overrides: Partial<FeatureTitleProps> = {}) {
  const title: FeatureTitleProps = {
    featureId: 1,
    title: "Fix the inventory",
    loadError: null,
    isAutoNaming: false,
    isAutoRenamePending: false,
    onAutoRename: vi.fn(),
    ...overrides,
  };
  return render(<PhoneFeatureTitle projectId={2} title={title} />);
}

describe("PhoneFeatureTitle", () => {
  beforeEach(() => {
    mocks.status = "idle";
  });

  it("shows the title after the project badge while the agent is idle", () => {
    renderTitle();
    expect(screen.getByRole("heading", { name: "Fix the inventory" })).toBeInTheDocument();
    expect(screen.getByTestId("project-badge")).toBeInTheDocument();
  });

  it("shows the agent's state in the status dot", () => {
    mocks.status = "agent";
    const view = renderTitle();
    expect(screen.getByRole("img", { name: "Agent working" })).toBeInTheDocument();
    view.unmount();

    mocks.status = "question";
    renderTitle();
    expect(screen.getByRole("img", { name: "Waiting on you" })).toBeInTheDocument();
  });

  it("keeps the badge while the title is unknown or being named", () => {
    const view = renderTitle({ title: undefined });
    expect(screen.getByTestId("project-badge")).toBeInTheDocument();
    expect(view.container.querySelector(".animate-pulse")).toBeInTheDocument();
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    view.unmount();

    renderTitle({ isAutoNaming: true });
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });

  it("says why there is no title, and prefers a title it knows", () => {
    const view = renderTitle({ title: undefined, loadError: "Could not load" });
    expect(screen.getByRole("alert")).toHaveTextContent("Could not load");
    view.unmount();

    renderTitle({ loadError: "Could not load" });
    expect(screen.getByRole("heading", { name: "Fix the inventory" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
