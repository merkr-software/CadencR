import { useState, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { render, screen, waitFor } from "@/test-utils";
import type { SkillMachineOption } from "@/lib/virtual-skill-machines";
import { SkillMachineControl } from "./VirtualSkillMachineControl";
import type { SkillMachines } from "./useSkillMachines";

const layout = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => layout.phone }));

function option(id: string, name: string, isSelf = false): SkillMachineOption {
  return {
    id,
    name,
    isSelf,
    unavailable: null,
    providerGap: null,
    exclusions: [],
    reasons: [],
  };
}

const MACHINES: SkillMachines = {
  status: "ready",
  options: [option("node-a", "Studio", true), option("node-b", "Linux box")],
  refresh: vi.fn(),
  autoOffered: false,
  placement: { status: "idle" },
};

function Harness(): ReactElement {
  const [value, setValue] = useState<string | undefined>(undefined);
  return <SkillMachineControl machines={MACHINES} value={value} onChange={setValue} />;
}

describe("SkillMachineControl", () => {
  beforeEach(() => {
    layout.phone = false;
  });

  it("focuses the machine search on desktop", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("combobox", { name: "Runs on: This machine" }));

    const search = await screen.findByRole("combobox", { name: "Search machines" });
    await waitFor(() => expect(search).toHaveFocus());
    expect(document.querySelector("[data-phone-sheet]")).toBeNull();
  });

  it("opens a bottom sheet on phone that focuses nothing, so no keyboard rises", async () => {
    layout.phone = true;
    const user = userEvent.setup();
    render(<Harness />);
    const trigger = screen.getByRole("combobox", { name: "Runs on: This machine" });
    await user.click(trigger);

    const sheet = await screen.findByRole("dialog", { name: "Runs on" });
    expect(sheet).toHaveAttribute("data-phone-sheet");
    // Give a deferred focus the time it would take to land.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(screen.getByRole("combobox", { name: "Search machines" })).not.toHaveFocus();

    await user.click(screen.getByRole("option", { name: /Linux box/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("combobox", { name: "Runs on: Linux box" })).toBeInTheDocument();
  });
});
