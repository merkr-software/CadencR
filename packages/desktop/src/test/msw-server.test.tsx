import { http, HttpResponse } from "msw";
import { expect, it, onTestFinished } from "vitest";
import {
  getArchivedFeatureCount,
  getGetArchivedFeatureCountQueryKey,
  useGetArchivedFeatureCount,
} from "@/api/generated";
import { createTestQueryClient, render } from "@/test-utils";
import { API_BASE_URL, assertNoApiFallbacks, server } from "./msw-server";

const endpoint = `${API_BASE_URL}/api/features/archived-count`;
const params = { project_id: 7 };

it("delivers an explicit MSW response before teardown cancels a just-mounted query", () => {
  server.use(http.get(endpoint, () => HttpResponse.json({ count: 3 })));
  const queryClient = createTestQueryClient();

  function Observer() {
    useGetArchivedFeatureCount(params, { query: { gcTime: Infinity } });
    return null;
  }

  render(<Observer />, { queryClient });
  // Leave the request pending. Vitest runs this check after RTL cleanup.
  onTestFinished(() => {
    expect(queryClient.getQueryData(getGetArchivedFeatureCountQueryKey(params))).toEqual({
      count: 3,
    });
  });
});

it("preserves explicit MSW errors and reports only calls to the legacy fallback", async () => {
  const data = { error: "Unavailable" };
  server.use(http.get(endpoint, () => HttpResponse.json(data, { status: 503 })));
  await expect(getArchivedFeatureCount(params)).rejects.toMatchObject({
    response: { status: 503, data },
  });

  await fetch(`${API_BASE_URL}/api/unexpected?value=private`);
  await fetch(`${API_BASE_URL}/api/unexpected?value=another`);
  expect(assertNoApiFallbacks).toThrow(
    new Error("[MSW] API requests without an explicit handler:\n  2 × GET /api/unexpected"),
  );
  expect(assertNoApiFallbacks).not.toThrow();
});
