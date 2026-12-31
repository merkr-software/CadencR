import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AxiosError, AxiosHeaders, type AxiosResponse } from "axios";
import { toast } from "@/lib/toast";
import type { MachinePairingCode, MeshNode } from "@/api/generated";
import { useRemoteStore } from "@/stores/remote-store";
import { act, createTestQueryClient, render, screen } from "@/test-utils";
import { AddMachineDialog } from "./AddMachineDialog";
import { withKnownId, type MintedCode } from "./share-code";

interface MutationOptions<T> {
  mutation?: { onSuccess?: (data: T) => unknown; onError?: (error: unknown) => unknown };
}

vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn() } }));

const mocks = vi.hoisted(() => ({
  nodes: vi.fn<() => Promise<MeshNode[]>>(),
  mint: vi.fn<() => Promise<MachinePairingCode>>(),
  pair: vi.fn<(variables: { data: { code: string } }) => Promise<MeshNode>>(),
}));

vi.mock("@/api/generated", async () => {
  const { useMutation, useQuery } = await import("@tanstack/react-query");
  return {
    getListMeshNodesQueryKey: () => ["/api/mesh/nodes"],
    useListMeshNodes: () => useQuery({ queryKey: ["/api/mesh/nodes"], queryFn: mocks.nodes }),
    useCreateMachinePairingCode: (options?: MutationOptions<MachinePairingCode>) =>
      useMutation({ mutationFn: () => mocks.mint(), onSuccess: options?.mutation?.onSuccess }),
    usePairMachine: (options?: MutationOptions<MeshNode>) =>
      useMutation({
        mutationFn: (variables: { data: { code: string } }) => mocks.pair(variables),
        onSuccess: options?.mutation?.onSuccess,
        onError: options?.mutation?.onError,
      }),
  };
});

const CODE = "cadencr-machine:eyJ2IjoxfQ";

function machine(id: string, name: string, isSelf = false): MeshNode {
  return {
    id,
    name,
    os: "linux",
    arch: "x86_64",
    cadencr_version: "0.18.0",
    headless: true,
    is_self: isSelf,
    linked: !isSelf,
    online: true,
    urls: [],
    urls_from_self: true,
  };
}

const self = machine("11111111-1111-4111-8111-111111111111", "laptop", true);
const devbox = machine("22222222-2222-4222-8222-222222222222", "devbox-01");

function apiError(status: number, code: string, error: string): AxiosError {
  const response = {
    status,
    statusText: "",
    headers: {},
    config: { headers: new AxiosHeaders() },
    data: { code, error },
  } satisfies AxiosResponse;
  return new AxiosError(error, "ERR_BAD_RESPONSE", undefined, undefined, response);
}

function pairingCode(): MachinePairingCode {
  return {
    code: CODE,
    expires_in_secs: 600,
    fingerprint: "AB:CD",
    name: "laptop",
    node_id: self.id,
    urls: [],
  };
}

/** The dialog as `PairedMachinesGroup` holds it: the code outlives each opening. */
function Opened({ onOpenChange = vi.fn() }: { onOpenChange?: (open: boolean) => void }) {
  const [minted, setMinted] = useState<MintedCode | null>(null);
  const [open, setOpen] = useState(true);
  if (!open) return <button onClick={() => setOpen(true)}>Reopen</button>;
  return (
    <AddMachineDialog
      minted={minted}
      onMinted={setMinted}
      onPaired={(node) => setMinted((current) => current && withKnownId(current, node.id))}
      onOpenChange={(next) => {
        onOpenChange(next);
        setOpen(next);
      }}
    />
  );
}

describe("AddMachineDialog", () => {
  const remoteState = useRemoteStore.getState();

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.nodes.mockResolvedValue([self]);
    mocks.mint.mockResolvedValue(pairingCode());
  });

  afterEach(() => useRemoteStore.setState(remoteState, true));

  it("makes a code here, with its countdown and the headless command", async () => {
    render(<Opened />);
    expect(await screen.findByText(CODE)).toBeInTheDocument();
    expect(screen.getByText("Expires in 10:00")).toBeInTheDocument();
    expect(screen.getByText(`cadencr pair --join ${CODE}`)).toBeInTheDocument();
    expect(mocks.mint).toHaveBeenCalledOnce();
  });

  it("names the machine that joined with the code", async () => {
    const queryClient = createTestQueryClient();
    render(<Opened />, { queryClient });
    await screen.findByText(CODE);
    act(() => queryClient.setQueryData(["/api/mesh/nodes"], [self, devbox]));
    expect(
      await screen.findByText("devbox-01 is now paired with this machine."),
    ).toBeInTheDocument();
  });

  it("offers to turn on remote access, then makes the code", async () => {
    mocks.mint.mockRejectedValueOnce(
      apiError(409, "MESH_PAIRING_REMOTE_DISABLED", "Turn remote access on"),
    );
    const enable = vi.fn(async () => {
      useRemoteStore.setState({ status: { enabled: true } as never });
    });
    useRemoteStore.setState({ enable, phase: "idle" });
    const { user } = render(<Opened />);
    await user.click(
      await screen.findByRole("button", { name: "Turn on remote access and make a code" }),
    );
    expect(enable).toHaveBeenCalledOnce();
    expect(await screen.findByText(CODE)).toBeInTheDocument();
    expect(mocks.mint).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      apiError(502, "MESH_PAIR_UNREACHABLE", "Cannot reach devbox-01 at https://10.0.0.2:5004"),
      "The other machine can't be reached",
      "Cannot reach devbox-01 at https://10.0.0.2:5004",
    ],
    [apiError(400, "MESH_PAIRING_CODE_INVALID", "used"), "The code was used or has expired", null],
    [apiError(400, "MESH_PAIR_SELF", "self"), "This code is this machine's own", null],
    [
      apiError(502, "MESH_PAIR_IDENTITY_MISMATCH", "mismatch"),
      "Another machine answered at that address",
      null,
    ],
  ])("explains a failed join: %#", async (error, title, detail) => {
    mocks.pair.mockRejectedValueOnce(error);
    const { user } = render(<Opened />);
    await user.click(screen.getByRole("tab", { name: "Join a machine" }));
    expect(screen.getByText("cadencr pair --machine")).toBeInTheDocument();
    await user.type(screen.getByRole("textbox"), `  ${CODE}  `);
    await user.click(screen.getByRole("button", { name: "Pair" }));
    expect(await screen.findByText(title)).toBeInTheDocument();
    if (detail) expect(screen.getByText(detail)).toBeInTheDocument();
    expect(mocks.pair).toHaveBeenCalledWith({ data: { code: CODE } });
  });

  // The service gives pairing 45 s end to end: the wait must say so.
  it("says a join can take up to a minute while it waits", async () => {
    let finish: (node: MeshNode) => void = () => undefined;
    mocks.pair.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const { user } = render(<Opened />);
    await user.click(screen.getByRole("tab", { name: "Join a machine" }));
    await user.type(screen.getByRole("textbox"), CODE);
    await user.click(screen.getByRole("button", { name: "Pair" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Reaching the other machine. This can take up to a minute.",
    );
    expect(screen.getByRole("button", { name: "Pairing…" })).toBeDisabled();
    await act(async () => finish(devbox));
    expect(await screen.findByText("Paired with devbox-01")).toBeInTheDocument();
  });

  it("shows the machine it joined", async () => {
    mocks.pair.mockResolvedValueOnce(devbox);
    const onOpenChange = vi.fn();
    const { user } = render(<Opened onOpenChange={onOpenChange} />);
    await user.click(screen.getByRole("tab", { name: "Join a machine" }));
    await user.type(screen.getByRole("textbox"), CODE);
    await user.click(screen.getByRole("button", { name: "Pair" }));
    expect(await screen.findByText("Paired with devbox-01")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("shows the same code again when reopened, since a new one would invalidate it", async () => {
    const { user } = render(<Opened />);
    await screen.findByText(CODE);
    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("button", { name: "Reopen" }));
    expect(await screen.findByText(CODE)).toBeInTheDocument();
    expect(mocks.mint).toHaveBeenCalledOnce();
  });

  it("does not take a machine joined from this dialog for the code being used", async () => {
    mocks.pair.mockResolvedValueOnce(devbox);
    const queryClient = createTestQueryClient();
    const { user } = render(<Opened />, { queryClient });
    await screen.findByText(CODE);
    await user.click(screen.getByRole("tab", { name: "Join a machine" }));
    await user.type(screen.getByRole("textbox"), "cadencr-machine:other");
    await user.click(screen.getByRole("button", { name: "Pair" }));
    await screen.findByText("Paired with devbox-01");
    act(() => queryClient.setQueryData(["/api/mesh/nodes"], [self, devbox]));
    await user.click(screen.getByRole("tab", { name: "Add this machine to another" }));
    expect(screen.getByText(CODE)).toBeInTheDocument();
    expect(
      screen.queryByText("devbox-01 is now paired with this machine."),
    ).not.toBeInTheDocument();
  });

  it("reports a join that fails after the dialog was closed", async () => {
    let fail: (error: unknown) => void = () => undefined;
    mocks.pair.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    const { user } = render(<Opened />);
    await user.click(screen.getByRole("tab", { name: "Join a machine" }));
    await user.type(screen.getByRole("textbox"), CODE);
    await user.click(screen.getByRole("button", { name: "Pair" }));
    await user.keyboard("{Escape}");
    await screen.findByRole("button", { name: "Reopen" });
    await act(async () => fail(apiError(400, "MESH_PAIRING_CODE_INVALID", "used")));
    expect(toast.error).toHaveBeenCalledWith("The code was used or has expired", {
      description: expect.stringContaining("Make a new one"),
    });
  });
});
