import { describe, expect, it, vi } from "vitest";
import { fetchPeerPins, pinsFromNodes } from "./mesh-peer-trust";

const BOX = Array.from({ length: 32 }, () => "AB").join(":");
const MINI = Array.from({ length: 32 }, () => "CD").join(":");

const nodes = [
  {
    id: "mini",
    is_self: true,
    urls: ["https://10.0.0.2:5006"],
    fingerprint: MINI,
    urls_from_self: true,
  },
  {
    id: "box",
    is_self: false,
    urls: ["https://10.0.0.5:5004", "http://10.0.0.5:5005", "https://box.tail.ts.net"],
    fingerprint: BOX,
    urls_from_self: true,
  },
  {
    id: "studio",
    is_self: false,
    urls: ["https://studio.example.net"],
    fingerprint: MINI,
    urls_from_self: false,
  },
  {
    id: "dark",
    is_self: false,
    urls: ["https://10.0.0.9:5004"],
    fingerprint: null,
    urls_from_self: true,
  },
];

const pinOf = (
  nodeId: string,
  origin: string,
  host: string,
  fingerprint: string,
  publicPki: boolean,
) => ({
  nodeId,
  origin,
  host,
  fingerprint,
  publicPki,
});

describe("pinsFromNodes", () => {
  it("pins each paired machine's https origins with its id and fingerprint, never this machine", () => {
    expect(pinsFromNodes(nodes)).toEqual([
      pinOf("box", "https://10.0.0.5:5004", "10.0.0.5", BOX, true),
      pinOf("box", "https://box.tail.ts.net", "box.tail.ts.net", BOX, true),
      // Learned through a relay: its DNS name never passes on the web PKI.
      pinOf("studio", "https://studio.example.net", "studio.example.net", MINI, false),
    ]);
  });

  it("pins nothing for a machine with a malformed fingerprint, and keeps the others", () => {
    const pins = pinsFromNodes([
      {
        id: "x",
        is_self: false,
        urls: ["https://10.0.0.9:5004"],
        fingerprint: "AB",
        urls_from_self: true,
      },
      {
        id: "box",
        is_self: false,
        urls: ["https://10.0.0.5:5004"],
        fingerprint: BOX,
        urls_from_self: true,
      },
    ]);
    expect(pins).toEqual([pinOf("box", "https://10.0.0.5:5004", "10.0.0.5", BOX, true)]);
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
      "https://studio.example.net",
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
