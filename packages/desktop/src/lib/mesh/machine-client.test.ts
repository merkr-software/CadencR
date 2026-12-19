import { AxiosHeaders, type AxiosAdapter, type InternalAxiosRequestConfig } from "axios";
import Axios from "axios";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMachineClient, machineBaseUrl } from "./machine-client";

const seen: InternalAxiosRequestConfig[] = [];

function answer(status: number, data: unknown = {}): AxiosAdapter {
  return (config) => {
    seen.push(config);
    const response = { status, data, statusText: "", headers: {}, config };
    if (status >= 400) {
      return Promise.reject(
        new Axios.AxiosError("refused", String(status), config, undefined, response),
      );
    }
    return Promise.resolve(response);
  };
}

afterEach(() => {
  seen.length = 0;
  Axios.defaults.adapter = undefined;
});

function client(onAuthRejected = vi.fn()) {
  return createMachineClient({
    nodeId: "box",
    baseUrl: "https://10.0.0.5:5004",
    token: "device-token",
    onAuthRejected,
  });
}

describe("createMachineClient", () => {
  it("calls the machine with this device's token there", async () => {
    Axios.defaults.adapter = answer(200, [{ id: 1 }]);
    await expect(client().get("/api/projects")).resolves.toEqual([{ id: 1 }]);
    expect(seen[0].baseURL).toBe("https://10.0.0.5:5004");
    expect(AxiosHeaders.from(seen[0].headers).get("X-Cadencr-Token")).toBe("device-token");
  });

  it.each([401, 403])("reports a %i to the registry and still rejects", async (status) => {
    Axios.defaults.adapter = answer(status, { error: "no", code: "MESH_TOKEN_INVALID" });
    const onAuthRejected = vi.fn();
    await expect(client(onAuthRejected).get("/api/projects")).rejects.toThrow();
    expect(onAuthRejected).toHaveBeenCalledTimes(1);
  });

  it.each([401, 500])("never lets the token out with a %i error", async (status) => {
    Axios.defaults.adapter = answer(status);
    const error: unknown = await client()
      .get("/api/projects")
      .catch((caught: unknown) => caught);
    expect(Axios.isAxiosError(error)).toBe(true);
    expect(JSON.stringify(Axios.isAxiosError(error) ? error.toJSON() : null)).not.toContain(
      "device-token",
    );
    if (Axios.isAxiosError(error)) {
      expect(AxiosHeaders.from(error.config?.headers).get("X-Cadencr-Token")).toBe("[redacted]");
      expect(AxiosHeaders.from(error.response?.config.headers).get("X-Cadencr-Token")).toBe(
        "[redacted]",
      );
    }
  });

  it("never lets the token out with a network error", async () => {
    Axios.defaults.adapter = (config) =>
      Promise.reject(new Axios.AxiosError("Network Error", "ERR_NETWORK", config));
    const error: unknown = await client()
      .get("/api/projects")
      .catch((caught: unknown) => caught);
    expect(Axios.isAxiosError(error) && JSON.stringify(error.toJSON())).not.toContain(
      "device-token",
    );
  });

  it("does not ask for a new token on other failures", async () => {
    Axios.defaults.adapter = answer(500);
    const onAuthRejected = vi.fn();
    await expect(client(onAuthRejected).get("/api/projects")).rejects.toThrow();
    expect(onAuthRejected).not.toHaveBeenCalled();
  });

  it("opens the machine's socket with the token as a subprotocol", () => {
    expect(client().socket()).toEqual({
      url: "wss://10.0.0.5:5004/ws",
      protocols: ["cadencr-token.device-token"],
    });
  });
});

describe("machineBaseUrl", () => {
  it("keeps only an http(s) origin without credentials", () => {
    expect(machineBaseUrl("https://box:5004/some/path")).toBe("https://box:5004");
    expect(machineBaseUrl("ftp://box")).toBeNull();
    expect(machineBaseUrl("https://u:p@box")).toBeNull();
    expect(machineBaseUrl("nope")).toBeNull();
  });
});
