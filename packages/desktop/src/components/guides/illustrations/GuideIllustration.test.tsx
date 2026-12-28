import { describe, expect, it } from "vitest";
import { render } from "@/test-utils";
import { GUIDES } from "@/lib/guides/guide-catalog";
import { GuideIllustration } from "./GuideIllustration";

const IDS = GUIDES.flatMap((guide) => guide.steps.map((step) => step.illustration));

describe("GuideIllustration", () => {
  it.each(IDS)("draws %s as a decorative, animated drawing", (id) => {
    const { container } = render(<GuideIllustration id={id} />);
    const svg = container.querySelector(`svg[data-illustration="${id}"]`);

    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveClass("guide-illu--animated");
    expect(svg?.querySelector("rect, path, circle")).not.toBeNull();
    expect(svg?.querySelector("text")).toBeNull();
  });

  it.each(IDS)("keeps a still %s free of the class its loops need", (id) => {
    const { container } = render(<GuideIllustration id={id} still />);

    expect(container.querySelector("svg")).toHaveClass("guide-illu--still");
    expect(container.querySelector(".guide-illu--animated")).toBeNull();
  });
});
