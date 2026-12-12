import { describe, expect, it } from "vitest";
import type { NodeCapabilities } from "@/api/generated";
import { classifyLastError, summarizeProviders } from "./mesh-node-summary";

describe("classifyLastError", () => {
  it.each([
    ["unreachable: https://10.0.0.2:5004: connection refused", "unreachable"],
    ["refused (401 UNAUTHORIZED): unknown token", "forgotten"],
    ["refused (403 MESH_NODE_REVOKED): this machine was unpaired", "unpaired"],
    ["refused (503 MESH_GATE_CLOSED): starting", "starting"],
    ["unreadable answer: expected value at line 1", "unreadable"],
    ["introduction refused: refused (500): boom", "introduction"],
    ["introduction timed out", "introduction"],
    ["key refused (MESH_IDENTITY_KEY_CHANGED): another key", "keyChanged"],
    ["refused (409 MESH_IDENTITY_KEY_CHANGED): another key", "keyRefused"],
    ["refused (500): database is locked", "other"],
    ["something new", "other"],
  ])("reads %s as %s", (raw, kind) => {
    expect(classifyLastError(raw)).toBe(kind);
  });
});

describe("summarizeProviders", () => {
  it("counts installed providers by sign-in state and leaves the others out", () => {
    const capabilities: NodeCapabilities = {
      can_execute: true,
      probed_at: "2026-12-11T10:00:00Z",
      git: { available: true, version: "2.47.0" },
      providers: [
        { id: "a", label: "A", installed: true, authenticated: true },
        { id: "b", label: "B", installed: true, authenticated: false },
        { id: "c", label: "C", installed: true, authenticated: null },
        { id: "d", label: "D", installed: false, authenticated: null },
      ],
    };
    expect(summarizeProviders(capabilities)).toEqual({ connected: 1, notConnected: 1, unknown: 1 });
  });
});
