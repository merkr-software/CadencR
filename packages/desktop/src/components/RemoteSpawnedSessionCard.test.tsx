import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteFollow } from "@/api/generated";
import { MachineScope } from "@/lib/mesh/machine-scope";
import { render, screen } from "@/test-utils";

const machine = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/mesh/machine-registry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mesh/machine-registry")>()),
  requireMachineClient: () => machine,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

const { RemoteSpawnedSessionCard } = await import("./RemoteSpawnedSessionCard");

const CHILD_NODE = "7a28576e-2445-43c4-8985-ffb42d503576";
const SESSION = "c86f71b8-2556-40e3-8e78-b4141f235850";

const FOLLOW: RemoteFollow = {
  node_id: CHILD_NODE,
  session_uuid: SESSION,
  state: "waiting",
  pending_gates: ["req-1"],
  follow_gates: true,
  follow_completion: true,
  updated_at: "2026-12-11 10:00:00",
};

beforeEach(() => {
  machine.get.mockReset();
});

describe("RemoteSpawnedSessionCard in another machine's transcript", () => {
  it("reads its follow state on the parent's machine, by that machine's conversation id", async () => {
    machine.get.mockResolvedValue([FOLLOW]);
    render(
      // B's conversation 7, shown from this machine: no session context here.
      <MachineScope nodeId="node-b" featureId={7}>
        <RemoteSpawnedSessionCard
          request={{ title: "Child", provider: "claude_code" } as never}
          spawned={{
            nodeId: CHILD_NODE,
            machineName: "Linux box",
            sessionUuid: SESSION,
            followed: true,
            conversationUuid: "02e3e8c0-a3d7-49a5-8a71-f00b4a25ec34",
            dispatchError: null,
          }}
        />
      </MachineScope>,
    );
    expect(await screen.findByText("Waiting for an answer")).toBeInTheDocument();
    expect(machine.get).toHaveBeenCalledWith("/api/features/7/remote-follows", expect.anything());
  });
});
