import { describe, expect, it, vi } from "vitest";
import type { UserTheme } from "@/api/generated";
import { render, screen } from "@/test-utils";
import { UserThemeCard } from "./UserThemeCard";

function renderCard(overrides: Partial<UserTheme>): void {
  const theme: UserTheme = {
    id: "aurora-theme",
    path: "/themes/aurora-theme/theme.json",
    content: "{}",
    assets: {},
    issues: [],
    theme: null,
    ...overrides,
  };
  render(
    <UserThemeCard
      theme={theme}
      isActive={false}
      isEnabled
      isDeleting={false}
      isOpening={false}
      onToggleEnabled={vi.fn()}
      onEdit={vi.fn()}
      onExport={vi.fn()}
      onDelete={vi.fn()}
    />,
  );
}

describe("UserThemeCard", () => {
  it("deletes a theme of its own", () => {
    renderCard({});
    expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
    expect(screen.queryByText(/Part of the plugin/)).not.toBeInTheDocument();
  });

  it("names the plugin of a theme that is one of its parts, and does not delete it alone", () => {
    renderCard({ bundle_id: "aurora" });
    expect(screen.getByText("Part of the plugin aurora")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
  });
});
