import { afterEach, describe, expect, it } from "vitest";
import { render, screen } from "@/test-utils";
import type { Feature } from "@/api/generated";
import { SidebarLensGroupHeader } from "@/components/SidebarLensGroupHeader";
import type { RowMachine } from "@/lib/row-machine";
import type { LensGroup } from "@/lib/sidebar-lens";
import { useRowMachineStore } from "@/stores/row-machine-store";
import { FeatureMachineBadge } from "./FeatureMachineBadge";

const remote: RowMachine = { id: "r", name: "build-box", isSelf: false, online: true };
const offline: RowMachine = { id: "o", name: "mac-mini", isSelf: false, online: false };

afterEach(() => useRowMachineStore.setState({ self: null, machines: new Map() }));

describe("FeatureMachineBadge", () => {
  it("names the machine and says where the conversation runs", () => {
    render(<FeatureMachineBadge badge={{ ...remote, style: "name" }} />);
    const badge = screen.getByRole("img", { name: "Runs on build-box" });
    expect(badge).toHaveTextContent("build-box");
    expect(badge).not.toHaveAttribute("data-machine-offline");
  });

  it("keeps the name for the tooltip when only the glyph shows", () => {
    render(<FeatureMachineBadge badge={{ ...remote, style: "icon" }} />);
    const badge = screen.getByRole("img", { name: "Runs on build-box" });
    expect(badge).toHaveAttribute("title", "Runs on build-box");
    expect(badge).not.toHaveTextContent("build-box");
  });

  it("says an offline machine is offline", () => {
    render(<FeatureMachineBadge badge={{ ...offline, style: "name" }} />);
    const badge = screen.getByRole("img", { name: "Runs on mac-mini (offline)" });
    expect(badge).toHaveAttribute("data-machine-offline");
  });

  it("calls this machine by its role until its name is known", () => {
    render(
      <FeatureMachineBadge badge={{ style: "name", name: null, isSelf: true, online: true }} />,
    );
    expect(screen.getByRole("img", { name: "Runs on this machine" })).toHaveTextContent(
      "This machine",
    );
  });
});

function feature(id: number): Feature {
  return { id, uuid: `feature-uuid-${id}`, project_id: 1, title: `Conversation ${id}` } as Feature;
}

function header(value: string | null, features: readonly Feature[]): LensGroup {
  return { key: `machine:${value ?? ""}`, lens: "machine", value, features };
}

describe("machine lens group header", () => {
  it("names this machine's group by its role, and another's by its name", () => {
    useRowMachineStore.setState({ machines: new Map([["feature-uuid-2", remote]]) });
    render(
      <>
        <SidebarLensGroupHeader
          group={header(null, [feature(1)])}
          folded={false}
          onToggle={() => {}}
        />
        <SidebarLensGroupHeader
          group={header("r", [feature(2)])}
          folded={false}
          onToggle={() => {}}
        />
      </>,
    );
    expect(screen.getByRole("button", { name: /This machine/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /build-box/ })).toBeInTheDocument();
  });

  it("dims an offline machine and says so to assistive tech", () => {
    useRowMachineStore.setState({ machines: new Map([["feature-uuid-3", offline]]) });
    render(
      <SidebarLensGroupHeader
        group={header("o", [feature(3)])}
        folded={false}
        onToggle={() => {}}
      />,
    );
    const button = screen.getByRole("button", { name: /mac-mini is offline/ });
    expect(button.querySelector("[data-machine-offline]")).toHaveAttribute(
      "title",
      "mac-mini is offline",
    );
  });
});
