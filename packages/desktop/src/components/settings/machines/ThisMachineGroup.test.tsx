import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NodeInfo } from "@/api/generated";
import { act, fireEvent, render, screen } from "@/test-utils";
import { ThisMachineGroup } from "./ThisMachineGroup";

interface RenameOptions {
  mutation: { onSuccess: (node: NodeInfo) => void };
}

const mocks = vi.hoisted(() => ({
  mutate: vi.fn(),
  options: null as RenameOptions | null,
}));

vi.mock("@/api/generated", () => ({
  getGetSelfNodeQueryKey: () => ["/api/mesh/self"],
  useUpdateSelfNode: (options: RenameOptions) => {
    mocks.options = options;
    return { mutate: mocks.mutate, isPending: false };
  },
}));

function node(name: string): NodeInfo {
  return {
    id: "6f1c2b9e-5a40-4a8e-9a3b-1c2d3e4f5a6b",
    name,
    os: "linux",
    arch: "x86_64",
    cadencr_version: "0.18.0",
    headless: true,
    is_self: true,
    base_url: null,
    capabilities: null,
    last_seen_at: null,
    created_at: "2026-12-11 10:00:00",
    updated_at: "2026-12-11 10:00:00",
  };
}

describe("ThisMachineGroup", () => {
  beforeEach(() => vi.clearAllMocks());

  it("describes the machine", () => {
    render(<ThisMachineGroup node={node("build-box")} />);
    expect(screen.getByText("Linux · x86_64")).toBeInTheDocument();
    expect(screen.getByText("Runs headless, with cadencr serve.")).toBeInTheDocument();
    expect(screen.getByText("6f1c2b9e-5a40-4a8e-9a3b-1c2d3e4f5a6b")).toBeInTheDocument();
  });

  it("shows the own name again after an emptied field is saved", () => {
    render(<ThisMachineGroup node={node("build-box")} />);
    const input = screen.getByRole("textbox", { name: /^Name/ });
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(mocks.mutate).toHaveBeenCalledWith({ data: { name: "" } });

    // The service answers with the computer's own name, the one already shown.
    act(() => mocks.options?.mutation.onSuccess(node("build-box")));
    expect(screen.getByRole("textbox", { name: /^Name/ })).toHaveValue("build-box");
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
  });

  it("drops an edit on Escape", () => {
    render(<ThisMachineGroup node={node("build-box")} />);
    const input = screen.getByRole("textbox", { name: /^Name/ });
    fireEvent.change(input, { target: { value: "Studio" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input).toHaveValue("build-box");
    expect(mocks.mutate).not.toHaveBeenCalled();
  });
});
