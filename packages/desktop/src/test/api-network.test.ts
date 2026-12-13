import http from "node:http";
import https from "node:https";
import { expect, it, vi } from "vitest";
import { API_BASE_URL, assertNoApiFallbacks, startApiNetwork, stopApiNetwork } from "./api-network";

function get(url: URL) {
  return new Promise<string>((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    client
      .get(url, (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => (body += chunk));
        response.on("end", () => resolve(body));
        response.on("error", reject);
      })
      .on("error", reject);
  });
}

it("keeps both Node transports intercepted through teardown and reports only API paths", async () => {
  const url = new URL(`${API_BASE_URL}/api/unexpected?value=private`);
  vi.stubGlobal("window", {});
  try {
    // The follow-up starts while teardown is waiting for the first requests.
    const [response, body] = await Promise.all([
      fetch(url).then(async (response) => {
        await fetch(url);
        return response;
      }),
      get(url),
      expect(stopApiNetwork()).rejects.toEqual(
        new Error("[MSW] API requests without an explicit handler:\n  3 × GET /api/unexpected"),
      ),
    ]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
    expect(body).toBe("{}");
    expect(assertNoApiFallbacks).not.toThrow();
  } finally {
    vi.unstubAllGlobals();
    await startApiNetwork();
  }
});
