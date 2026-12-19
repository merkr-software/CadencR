// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { MeshNode } from "@/api/generated";
import { act, renderHook } from "@/test-utils";
import { joinedWith, useKeptCode, type MintedCode } from "./share-code";

function node(id: string, isSelf = false): MeshNode {
  return {
    id,
    name: id,
    os: "linux",
    arch: "x86_64",
    cadencr_version: "0.18.0",
    headless: false,
    is_self: isSelf,
    linked: !isSelf,
    online: true,
    urls: [],
    urls_from_self: true,
  };
}

function code(knownIds: string[]): MintedCode {
  return {
    pairing: {
      code: "cadencr-machine:x",
      expires_in_secs: 600,
      fingerprint: "AB",
      name: "laptop",
      node_id: "self",
      urls: [],
    },
    expiresAt: Date.now() + 600_000,
    knownIds: new Set(knownIds),
  };
}

describe("useKeptCode", () => {
  it("keeps the code across pages and never reads a machine joined here as the code used", () => {
    const first = renderHook(() => useKeptCode());
    // Joined from the Join tab before any code existed; the list read for
    // the code below did not have it yet.
    act(() => first.result.current.notePaired("b"));
    act(() => first.result.current.keep(code(["self"])));
    first.unmount();

    const later = renderHook(() => useKeptCode());
    const kept = later.result.current.minted;
    if (!kept) throw new Error("the code was not kept");
    expect(joinedWith(kept, [node("self", true), node("b")])).toBeUndefined();
    expect(joinedWith(kept, [node("self", true), node("b"), node("c")])?.id).toBe("c");
  });
});
