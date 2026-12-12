// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { customInstanceResponse } from "@/api/client";
import { getEditorRoot } from "@/api/generated";
import { API_BASE_URL } from "./msw-server";
import { rejectApiRequests } from "./reject-api-requests";

it("reports generated and raw requests even if the caller consumes both rejections", async () => {
  const verify = rejectApiRequests();
  const results = await Promise.allSettled([
    getEditorRoot({ project_id: 1, feature_id: 41 }),
    customInstanceResponse({ url: "/api/document?path=private" }),
  ]);
  expect(verify).toThrow("GET /api/editor/root\nGET /api/document");
  expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
});

it("attributes an unawaited fetch to the test that started it", async () => {
  const verify = rejectApiRequests();
  const response = fetch(`${API_BASE_URL}/api/unexpected`, { method: "POST" });
  expect(verify).toThrow("POST /api/unexpected");
  expect((await response).status).toBe(500);
});

it("leaves assets alone and restores the original fetch after verification", async () => {
  const original = globalThis.fetch;
  const verify = rejectApiRequests();
  const asset = await fetch("data:text/plain,icon");
  verify();
  expect(await asset.text()).toBe("icon");
  expect(globalThis.fetch).toBe(original);
});
