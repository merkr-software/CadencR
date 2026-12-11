import { describe, expect, it } from "vitest";
import type { DeviceBundleData } from "./device-bundle";
import { buildRegistryMachines, peerPins, pickBaseUrl } from "./machine-registry-bundle";

const FINGERPRINT = "AA:BB:CC";

function bundle(): DeviceBundleData {
  return {
    device_uuid: "device-1",
    machines: [
      { node_id: "self", name: "laptop", is_self: true, online: true, urls: [] },
      {
        node_id: "box",
        name: "devbox-01",
        is_self: false,
        online: true,
        urls: ["https://10.0.0.5:5004", "https://box.tail.ts.net:5004/"],
        fingerprint: FINGERPRINT,
        device_token: "token-box",
      },
      {
        node_id: "mini",
        name: "mac-mini",
        is_self: false,
        online: false,
        urls: ["http://mini.local:5004"],
        device_token: null,
      },
    ],
  };
}

describe("pickBaseUrl", () => {
  it("keeps the URL in use while the machine still lists it", () => {
    expect(pickBaseUrl(["https://a:1", "https://b:2"], "https://b:2")).toBe("https://b:2");
  });

  it("falls back to the first usable URL, as an origin", () => {
    expect(pickBaseUrl(["not a url", "https://b:2/path"], "https://gone:3")).toBe("https://b:2");
    expect(pickBaseUrl([], null)).toBeNull();
  });
});

describe("buildRegistryMachines", () => {
  it("separates this machine from its peers, in the bundle's order", () => {
    const { machines, peerIds, selfId } = buildRegistryMachines(bundle(), {});
    expect(selfId).toBe("self");
    expect(peerIds).toEqual(["box", "mini"]);
    expect(machines.self).toMatchObject({ isSelf: true, connection: "online", baseUrl: null });
  });

  it("derives each peer's connection and base URL from the bundle", () => {
    const { machines } = buildRegistryMachines(bundle(), {});
    expect(machines.box).toMatchObject({
      connection: "connecting",
      baseUrl: "https://10.0.0.5:5004",
      fingerprint: FINGERPRINT,
    });
    // Listed but without a token for this device.
    expect(machines.mini.connection).toBe("error");
  });

  it("keeps an online peer online and on the URL it already uses", () => {
    const first = buildRegistryMachines(bundle(), {}).machines;
    const previous = {
      ...first,
      box: { ...first.box, connection: "online" as const, baseUrl: "https://box.tail.ts.net:5004" },
    };
    const { machines } = buildRegistryMachines(bundle(), previous);
    expect(machines.box.connection).toBe("online");
    expect(machines.box.baseUrl).toBe("https://box.tail.ts.net:5004");
  });
});

describe("peerPins", () => {
  it("pins every https origin of each peer that has a fingerprint, never this machine", () => {
    const { machines, peerIds } = buildRegistryMachines(bundle(), {});
    expect(peerPins(machines, peerIds)).toEqual([
      { url: "https://10.0.0.5:5004", fingerprint: FINGERPRINT },
      { url: "https://box.tail.ts.net:5004", fingerprint: FINGERPRINT },
    ]);
  });
});
