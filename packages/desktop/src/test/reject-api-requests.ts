import type { AxiosRequestConfig } from "axios";
import { vi } from "vitest";
import * as client from "@/api/client";
import { API_BASE_URL } from "./msw-server";

/**
 * Opt in with beforeEach(rejectApiRequests) in suites mocking above the HTTP
 * client. Record calls synchronously, before unmount aborts XHR or MSW's
 * empty 200 arrives in the next test. React Query can consume a rejection,
 * so also fail the test at teardown.
 */
export function rejectApiRequests() {
  const unexpected: string[] = [];
  function record(method: string, path: string) {
    const request = `${method.toUpperCase()} ${path}`;
    unexpected.push(request);
    return `Unexpected API request: ${request}`;
  }
  async function reject({ method = "GET", url = "" }: AxiosRequestConfig): Promise<never> {
    throw new Error(record(method, new URL(url, API_BASE_URL).pathname));
  }

  const json = vi.spyOn(client, "customInstance").mockImplementation(reject);
  const raw = vi.spyOn(client, "customInstanceResponse").mockImplementation(reject);
  const fetch = globalThis.fetch;
  const direct = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = typeof input === "object" && "url" in input ? input : null;
    const url = new URL(request?.url ?? String(input), API_BASE_URL);
    if (!url.href.startsWith(`${API_BASE_URL}/api/`)) return fetch(input, init);
    const error = record(init?.method ?? request?.method ?? "GET", url.pathname);
    return Response.json({ error }, { status: 500 });
  });

  return () => {
    json.mockRestore();
    raw.mockRestore();
    direct.mockRestore();
    if (unexpected.length) throw new Error(`Unexpected API requests:\n${unexpected.join("\n")}`);
  };
}
