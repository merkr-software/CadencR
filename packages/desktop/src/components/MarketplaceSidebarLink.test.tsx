import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { render, screen } from "@/test-utils";
import { collectSidebarNavItems } from "@/hooks/useSidebarKeyboardNavigation";
import { MarketplaceSidebarLink } from "./MarketplaceSidebarLink";

const mocks = vi.hoisted(() => ({ navigate: vi.fn(), updates: 0 }));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  useRouterState: () => false,
  Link: ({ children, to, ...props }: { children: React.ReactNode; to: string }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));
vi.mock("@/hooks/useMarketplaceListings", () => ({
  useMarketplaceUpdateCount: () => mocks.updates,
}));

describe("MarketplaceSidebarLink", () => {
  beforeEach(() => {
    mocks.navigate.mockReset();
    mocks.updates = 0;
  });

  it("is a plain link when nothing can be updated", () => {
    render(<MarketplaceSidebarLink />);
    expect(screen.getByRole("link", { name: "Marketplace" })).toHaveAttribute(
      "href",
      "/marketplace",
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("opens the Updates view from its own button, outside the link", async () => {
    mocks.updates = 2;
    render(<MarketplaceSidebarLink />);
    const button = screen.getByRole("button", { name: "2 updates available. Show updates" });
    expect(screen.getByRole("link", { name: "Marketplace" })).not.toContainElement(button);
    await userEvent.click(button);
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/marketplace",
      search: { view: "updates" },
    });
  });

  it("gives the sidebar's arrow keys both controls", () => {
    mocks.updates = 1;
    const { container } = render(<MarketplaceSidebarLink />);
    expect(collectSidebarNavItems(container)).toEqual([
      screen.getByRole("link", { name: "Marketplace" }),
      screen.getByRole("button", { name: "1 update available. Show update" }),
    ]);
  });
});
