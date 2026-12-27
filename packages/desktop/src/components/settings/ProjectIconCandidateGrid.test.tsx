import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@/test-utils";
import { ProjectIconCandidateGrid } from "./ProjectIconCandidateGrid";

vi.mock("@/hooks/useProjectColor", () => ({ useProjectColor: () => "3b82f6" }));
vi.mock("@/components/ProjectBadge", () => ({ ProjectBadge: () => null }));
vi.mock("@/lib/project-icon", () => ({
  projectIconBlob: () => new Promise(() => undefined),
  projectIconQueryKey: (projectId: number, path: string) => ["icon", projectId, path],
}));

const candidates = Array.from({ length: 15 }, (_, index) => ({
  path: `public/logo-${index}.svg`,
  name: `logo-${index}.svg`,
  size_bytes: 10,
}));

function renderGrid(selectedPath: string) {
  const onSelect = vi.fn();
  const view = render(
    <ProjectIconCandidateGrid
      projectId={1}
      candidates={candidates}
      scanning={false}
      selectedPath={selectedPath}
      onSelect={onSelect}
    />,
  );
  return { ...view, onSelect };
}

const selected = () =>
  screen.getAllByRole("button", { pressed: true }).map((tile) => tile.textContent);

describe("ProjectIconCandidateGrid", () => {
  it("goes back to the color dot by clearing the icon", async () => {
    const { user, onSelect } = renderGrid("public/logo-0.svg");
    expect(selected()).toEqual(["logo-0.svg"]);
    await user.click(screen.getByRole("button", { name: "Color dot" }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("");
  });

  it("shows a file picked by hand among the choices", () => {
    renderGrid("/Users/me/Pictures/brand.png");
    expect(selected()).toEqual(["brand.png"]);
  });

  it("shows a choice below the fold, once, folded or not", async () => {
    const { user } = renderGrid("public/logo-14.svg");
    expect(selected()).toEqual(["logo-14.svg"]);
    await user.click(screen.getByRole("button", { name: /Show 2 more/ }));
    expect(screen.getAllByRole("button", { name: "logo-14.svg" })).toHaveLength(1);
  });
});
