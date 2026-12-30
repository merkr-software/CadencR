import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@/test-utils";
import { CadencrLogo } from "./CadencrLogo";

vi.mock("@/hooks/useTheme", () => ({
  useTheme: () => ({
    themeId: "aurora",
    theme: {
      logo: {
        ink: "#222429",
        alt: "Cadencr",
        variant: "light",
        displayScale: 1.24,
      },
    },
    setTheme: vi.fn(),
    isLoading: false,
  }),
}));

describe("CadencrLogo", () => {
  it("draws the ring in the theme's ink, at its display scale", () => {
    render(<CadencrLogo className="size-11" />);

    const logo = screen.getByRole("img", { name: "Cadencr" });
    expect(logo.querySelector("g")).toHaveAttribute("fill", "#222429");
    expect(logo.querySelectorAll("g > circle")).toHaveLength(12);
    expect(logo).toHaveStyle({ transform: "scale(1.24)" });
  });

  it("leaves the core to the theme's primary color", () => {
    render(<CadencrLogo />);

    const core = screen.getByRole("img", { name: "Cadencr" }).querySelector(":scope > circle");
    expect(core).toHaveClass("fill-primary");
    expect(core).not.toHaveAttribute("fill");
  });
});
