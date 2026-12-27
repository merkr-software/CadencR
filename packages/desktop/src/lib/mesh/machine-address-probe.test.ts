import Axios, { type AxiosAdapter } from "axios";
import { afterEach, describe, expect, it, vi } from "vitest";
import { alternateBaseUrls, answersAs, findReachableAddress } from "./machine-address-probe";

afterEach(() => {
  Axios.defaults.adapter = undefined;
});

describe("alternateBaseUrls", () => {
  it("lists the other usable origins, in the machine's order, once each", () => {
    expect(
      alternateBaseUrls(
        ["https://stale.ts.net", "https://10.0.0.5:5004/", "nonsense", "https://10.0.0.5:5004"],
        "https://stale.ts.net",
      ),
    ).toEqual(["https://10.0.0.5:5004"]);
  });
});

describe("findReachableAddress", () => {
  it("returns the first address that answers as the machine", async () => {
    const probe = vi.fn((_node: string, url: string) =>
      url === "https://10.0.0.5:5004"
        ? Promise.resolve(true)
        : Promise.reject(new Error("ERR_CONNECTION_REFUSED")),
    );
    await expect(
      findReachableAddress("box", ["https://dead:5004", "https://10.0.0.5:5004"], "t", probe),
    ).resolves.toBe("https://10.0.0.5:5004");
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it("returns null when none answers", async () => {
    const probe = vi.fn(() => Promise.resolve(false));
    await expect(findReachableAddress("box", ["https://a"], "t", probe)).resolves.toBeNull();
  });
});

describe("answersAs", () => {
  function nodes(data: unknown): AxiosAdapter {
    return (config) => Promise.resolve({ status: 200, data, statusText: "", headers: {}, config });
  }

  it("is true only when the address names the machine itself", async () => {
    Axios.defaults.adapter = nodes([{ id: "box", is_self: true }]);
    await expect(answersAs("box", "https://10.0.0.5:5004", "t")).resolves.toBe(true);
    // Another machine answers at that address.
    Axios.defaults.adapter = nodes([
      { id: "mini", is_self: true },
      { id: "box", is_self: false },
    ]);
    await expect(answersAs("box", "https://10.0.0.5:5004", "t")).resolves.toBe(false);
  });
});
