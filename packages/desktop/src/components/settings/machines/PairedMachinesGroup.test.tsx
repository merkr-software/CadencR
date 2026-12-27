import { beforeEach, describe, expect, it, vi } from "vitest";
import { AxiosError, AxiosHeaders, type AxiosResponse } from "axios";
import type { MeshNode } from "@/api/generated";
import { act, render, screen, within } from "@/test-utils";
import { PairedMachinesGroup } from "./PairedMachinesGroup";

const mocks = vi.hoisted(() => ({
  query: {
    isPending: false,
    isError: false,
    error: null as unknown,
    data: [] as MeshNode[] | undefined,
  },
  remote: false,
  sync: vi.fn(),
  unpair: vi.fn<(variables: unknown) => Promise<MeshNode[]>>(async () => []),
}));

vi.mock("@/api/generated", () => ({
  getListMeshNodesQueryKey: () => ["/api/mesh/nodes"],
  useListMeshNodes: () => mocks.query,
  useSyncMeshNow: () => ({ mutate: mocks.sync, isPending: false }),
  useUnpairMachine: () => ({ mutateAsync: mocks.unpair, isPending: false, isError: false }),
}));
vi.mock("@/lib/remote/device-token", () => ({ isBrowserRemote: () => mocks.remote }));
vi.mock("./AddMachineDialog", () => ({
  AddMachineDialog: () => <div role="dialog" aria-label="Add a machine dialog" />,
}));

const SELF_ID = "11111111-1111-4111-8111-111111111111";
const PEER_ID = "22222222-2222-4222-8222-222222222222";

function node(overrides: Partial<MeshNode>): MeshNode {
  return {
    id: PEER_ID,
    name: "devbox-01",
    os: "linux",
    arch: "x86_64",
    cadencr_version: "0.18.0",
    headless: false,
    is_self: false,
    linked: true,
    online: true,
    urls: ["https://10.0.0.2:5004"],
    urls_from_self: true,
    last_seen_at: "2026-12-11 10:00:00",
    last_error: null,
    capabilities: {
      can_execute: true,
      probed_at: "2026-12-11T10:00:00Z",
      git: { available: true },
      providers: [
        { id: "a", label: "A", installed: true, authenticated: true },
        { id: "b", label: "B", installed: true, authenticated: false },
        { id: "c", label: "C", installed: true, authenticated: null },
      ],
    },
    ...overrides,
  };
}

const self = node({ id: SELF_ID, name: "laptop", is_self: true, linked: false });

function list(...peers: MeshNode[]): void {
  mocks.query = { isPending: false, isError: false, error: null, data: [self, ...peers] };
}

describe("PairedMachinesGroup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.remote = false;
  });

  it("shows an online machine with its system, version and capabilities", () => {
    list(node({ headless: true }));
    render(<PairedMachinesGroup />);
    expect(screen.getByText("devbox-01")).toBeInTheDocument();
    expect(screen.getByText("Headless")).toBeInTheDocument();
    expect(screen.getByText("Online")).toBeInTheDocument();
    expect(screen.getByText("Runs agents")).toBeInTheDocument();
    expect(screen.getByText("1 provider signed in")).toBeInTheDocument();
    expect(screen.getByText("1 signed out")).toBeInTheDocument();
    expect(screen.getByText("1 sign-in unknown")).toBeInTheDocument();
    expect(screen.queryByText(/Update both to the same version/)).not.toBeInTheDocument();
    // This machine is the page's first group, not a paired machine.
    expect(screen.queryByText("laptop")).not.toBeInTheDocument();
  });

  it("shows an offline machine with when it was last seen, and keeps that age current", () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(Date.UTC(2026, 11, 11, 10, 5));
    try {
      list(node({ online: false }));
      render(<PairedMachinesGroup />);
      expect(screen.getByText("Offline, seen 5 min ago")).toBeInTheDocument();
      // The list itself does not change while the machine stays offline.
      act(() => vi.advanceTimersByTime(2 * 60_000));
      expect(screen.getByText("Offline, seen 7 min ago")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("explains the last failed call in plain words, keeping the raw text at hand", () => {
    list(node({ online: false, last_error: "unreachable: https://10.0.0.2:5004: timed out" }));
    render(<PairedMachinesGroup />);
    const error = screen.getByText(/Can't be reached\. Check that it is on/);
    expect(error).toHaveAttribute("title", "unreachable: https://10.0.0.2:5004: timed out");
  });

  it("flags a machine on another CadencR version", () => {
    list(node({ cadencr_version: "0.17.2" }));
    render(<PairedMachinesGroup />);
    expect(
      screen.getByText(
        "This machine runs CadencR 0.18.0. Update both to the same version so they understand each other.",
      ),
    ).toBeInTheDocument();
  });

  it("shows its addresses on demand", async () => {
    list(node({}));
    const { user } = render(<PairedMachinesGroup />);
    expect(screen.queryByText("https://10.0.0.2:5004")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Addresses" }));
    expect(screen.getByText("https://10.0.0.2:5004")).toBeInTheDocument();
  });

  it("explains pairing when there is no other machine and leads to the add flow", async () => {
    list();
    const { user } = render(<PairedMachinesGroup />);
    expect(screen.getByText("No other machine yet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sync now" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add a machine" }));
    expect(screen.getByRole("dialog", { name: "Add a machine dialog" })).toBeInTheDocument();
  });

  it("reports a list that cannot be read", () => {
    mocks.query = { isPending: false, isError: true, error: new Error("boom"), data: undefined };
    render(<PairedMachinesGroup />);
    expect(screen.getByText(/Could not read paired machines/)).toBeInTheDocument();
  });

  it("keeps the list when a later poll fails", () => {
    mocks.query = {
      isPending: false,
      isError: true,
      error: new Error("boom"),
      data: [self, node({})],
    };
    render(<PairedMachinesGroup />);
    expect(screen.getByText("devbox-01")).toBeInTheDocument();
    expect(screen.queryByText(/Could not read paired machines/)).not.toBeInTheDocument();
  });

  it("syncs now", async () => {
    list(node({}));
    const { user } = render(<PairedMachinesGroup />);
    await user.click(screen.getByRole("button", { name: "Sync now" }));
    expect(mocks.sync).toHaveBeenCalledOnce();
  });

  it("unpairs only after a confirmation that it applies everywhere", async () => {
    list(node({}));
    const { user } = render(<PairedMachinesGroup />);
    await user.click(screen.getByRole("button", { name: "Unpair devbox-01" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/Every one of your machines forgets it/)).toBeInTheDocument();
    expect(mocks.unpair).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Unpair everywhere" }));
    expect(mocks.unpair).toHaveBeenCalledExactlyOnceWith({ id: PEER_ID });
  });

  // The service refuses to unpair a machine it could not tell of revocations
  // it lacks: the dialog said only "Could not unpair it", with no way out.
  it("explains a refusal for pending revocations and offers to unpair anyway", async () => {
    list(node({}));
    const response = {
      status: 409,
      statusText: "",
      headers: {},
      config: { headers: new AxiosHeaders() },
      data: {
        code: "MESH_UNPAIR_REVOCATIONS_PENDING",
        error: "devbox-01 has not received 2 revocation(s)",
        details: { pending: 2, outcome: "Offline", error: "no answer within 30 s" },
      },
    } satisfies AxiosResponse;
    mocks.unpair.mockRejectedValueOnce(
      new AxiosError("refused", "ERR_BAD_REQUEST", undefined, undefined, response),
    );
    const { user } = render(<PairedMachinesGroup />);
    await user.click(screen.getByRole("button", { name: "Unpair devbox-01" }));
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Unpair everywhere" }));

    const notice = await within(dialog).findByRole("alert");
    expect(notice).toHaveTextContent("devbox-01 has missed 2 revocations");
    expect(notice).toHaveTextContent(/may stay accepted by that machine/);
    expect(notice).toHaveTextContent("no answer within 30 s");
    expect(within(dialog).queryByText(/Could not unpair it/)).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Unpair anyway" }));
    expect(mocks.unpair).toHaveBeenLastCalledWith({ id: PEER_ID, params: { force: true } });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("says a single missed revocation in the singular", async () => {
    list(node({}));
    const response = {
      status: 409,
      statusText: "",
      headers: {},
      config: { headers: new AxiosHeaders() },
      data: {
        code: "MESH_UNPAIR_REVOCATIONS_PENDING",
        error: "devbox-01 has not received 1 revocation(s)",
        details: { pending: 1, outcome: "Offline", error: "no answer within 30 s" },
      },
    } satisfies AxiosResponse;
    mocks.unpair.mockRejectedValueOnce(
      new AxiosError("refused", "ERR_BAD_REQUEST", undefined, undefined, response),
    );
    const { user } = render(<PairedMachinesGroup />);
    await user.click(screen.getByRole("button", { name: "Unpair devbox-01" }));
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Unpair everywhere" }));

    const notice = await within(dialog).findByRole("alert");
    expect(notice).toHaveTextContent("devbox-01 has missed 1 revocation");
    expect(notice).toHaveTextContent(/to receive it, .* a phone or browser you revoked/);
  });

  it("is read-only in a paired phone or browser, and says where to manage it", () => {
    mocks.remote = true;
    list(node({}));
    render(<PairedMachinesGroup />);
    expect(screen.getByText(/from the CadencR app on this machine/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Unpair devbox-01" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add a machine" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sync now" })).not.toBeInTheDocument();
  });
});
