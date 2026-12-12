import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MeshNode } from "@/api/generated";
import { render, screen } from "@/test-utils";
import { ProjectPreferredMachineSetting } from "./ProjectPreferredMachineSetting";

const { mockUseListMeshNodes } = vi.hoisted(() => ({ mockUseListMeshNodes: vi.fn() }));
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useListMeshNodes: (...args: unknown[]) => mockUseListMeshNodes(...args),
}));

const node = (id: string, name: string, extra: Partial<MeshNode> = {}) =>
  ({ id, name, is_self: false, online: true, ...extra }) as MeshNode;

const B = "0b7d5c2e-6f1a-4c3b-9d8e-1a2b3c4d5e6f";

beforeEach(() => {
  mockUseListMeshNodes.mockReturnValue({
    data: [
      node("self-id", "laptop", { is_self: true }),
      node(B, "devbox"),
      node("c-id", "nas", { online: false }),
    ],
    isError: false,
  });
});

describe("ProjectPreferredMachineSetting", () => {
  it("lists none, this machine and each paired machine, offline ones marked, and saves a node id", async () => {
    const onSave = vi.fn();
    render(<ProjectPreferredMachineSetting value="" enabled onSave={onSave} />);
    const trigger = screen.getByRole("combobox", { name: "Preferred machine" });
    expect(trigger).toHaveTextContent("No preference");
    await userEvent.click(trigger);
    const options = screen.getAllByRole("option").map((option) => option.textContent);
    expect(options).toEqual(["No preference", "This machine (laptop)", "devbox", "nas (offline)"]);
    await userEvent.click(screen.getByRole("option", { name: "devbox" }));
    expect(onSave).toHaveBeenCalledWith(B);
  });

  it("says the setting applies on every machine", () => {
    render(<ProjectPreferredMachineSetting value="" enabled onSave={vi.fn()} />);
    expect(screen.getByText(/Applies on all your machines\./)).toBeInTheDocument();
  });

  it("clears the pin with an empty value and names a machine no longer paired", async () => {
    const onSave = vi.fn();
    render(<ProjectPreferredMachineSetting value="deadbeef-0000" enabled onSave={onSave} />);
    const trigger = screen.getByRole("combobox", { name: "Preferred machine" });
    expect(trigger).toHaveTextContent("A machine no longer paired (deadbeef)");
    await userEvent.click(trigger);
    await userEvent.click(screen.getByRole("option", { name: "No preference" }));
    expect(onSave).toHaveBeenCalledWith("");
  });
});
