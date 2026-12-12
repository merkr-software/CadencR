import { describe, expect, it } from "vitest";
import { listMachineActiveFeatures, listMachineProjects } from "./machine-api";
import type { MachineClient } from "./machine-client";

function answering(data: unknown): MachineClient {
  return { get: () => Promise.resolve(data) } as unknown as MachineClient;
}

const feature = {
  id: 4,
  uuid: "u-4",
  project_id: 1,
  title: "Fix login",
  status: "active",
  type: "ws-session",
  created_at: "2026-12-01 10:00:00",
  is_pinned: false,
  label: "auth",
};

describe("another machine's lists", () => {
  it("keeps what this client reads, typed, and nothing else", async () => {
    await expect(
      listMachineActiveFeatures(answering([{ ...feature, secret_field: { a: 1 } }])),
    ).resolves.toEqual([feature]);
  });

  it("refuses a field this client reads with the wrong type", async () => {
    // A label the sidebar filter would read as text.
    await expect(
      listMachineActiveFeatures(answering([{ ...feature, label: { text: "auth" } }])),
    ).rejects.toThrow();
    await expect(
      listMachineActiveFeatures(answering([{ ...feature, is_pinned: "yes" }])),
    ).rejects.toThrow();
    await expect(
      listMachineProjects(answering([{ id: 1, name: "app", path: 7, created_at: "x" }])),
    ).rejects.toThrow();
  });

  it("reads an older machine's list, without the newer flags", async () => {
    const { is_pinned: _pinned, ...older } = feature;
    await expect(listMachineActiveFeatures(answering([older]))).resolves.toEqual([
      { ...older, is_pinned: false },
    ]);
    await expect(
      listMachineProjects(answering([{ id: 1, name: "app", path: "/a", created_at: "x" }])),
    ).resolves.toEqual([{ id: 1, name: "app", path: "/a", created_at: "x", path_missing: false }]);
  });
});
