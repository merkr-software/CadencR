import { describe, expect, it, vi } from "vitest";
import { fetchPeerPins, pinsFromNodes } from "./mesh-peer-trust";

const BOX = Array.from({ length: 32 }, () => "AB").join(":");
const MINI = Array.from({ length: 32 }, () => "CD").join(":");

const nodes = [
  { is_self: true, urls: ["https://10.0.0.2:5006"], fingerprint: MINI },
  {
    is_self: false,
    urls: ["https://10.0.0.5:5004", "http://10.0.0.5:5005", "https://box.tail.ts.net"],
    fingerprint: BOX,
  },
  { is_self: false, urls: ["https://10.0.0.9:5004"], fingerprint: null },
];

describe("pinsFromNodes", () => {
  it("pins each paired machine's https origins with its fingerprint, never this machine", () => {
    expect(pinsFromNodes(nodes)).toEqual([
      { origin: "https://10.0.0.5:5004", host: "10.0.0.5", fingerprint: BOX },
      { origin: "https://box.tail.ts.net", host: "box.tail.ts.net", fingerprint: BOX },
    ]);
  });

  it("pins nothing for a machine with a malformed fingerprint, and keeps the others", () => {
    const pins = pinsFromNodes([
      { is_self: false, urls: ["https://10.0.0.9:5004"], fingerprint: "AB" },
      { is_self: false, urls: ["https://10.0.0.5:5004"], fingerprint: BOX },
    ]);
    expect(pins).toEqual([{ origin: "https://10.0.0.5:5004", host: "10.0.0.5", fingerprint: BOX }]);
  });
});

describe("fetchPeerPins", () => {
  it("reads the node list from the local service with the launch credential, no redirect", async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(Response.json(nodes)));
    const pins = await fetchPeerPins(
      { baseUrl: "http://127.0.0.1:5005", authToken: "launch" },
      fetchImpl as unknown as typeof fetch,
    );
    expect(pins.map((pin) => pin.origin)).toEqual([
      "https://10.0.0.5:5004",
      "https://box.tail.ts.net",
    ]);
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://127.0.0.1:5005/api/mesh/nodes",
      expect.objectContaining({ headers: { "x-cadencr-token": "launch" }, redirect: "error" }),
    );
  });

  it("fails without the credential or on an error answer", async () => {
    await expect(
      fetchPeerPins({ baseUrl: "http://127.0.0.1:5005", authToken: null }),
    ).rejects.toThrow();
    const failing = vi.fn(() => Promise.resolve(new Response("no", { status: 500 })));
    await expect(
      fetchPeerPins(
        { baseUrl: "http://127.0.0.1:5005", authToken: "launch" },
        failing as unknown as typeof fetch,
      ),
    ).rejects.toThrow(/HTTP 500/);
  });
});
