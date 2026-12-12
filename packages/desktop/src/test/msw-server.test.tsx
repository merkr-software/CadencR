import { http, HttpResponse } from "msw";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  getArchivedFeatureCount,
  getGetArchivedFeatureCountQueryKey,
  useGetArchivedFeatureCount,
} from "@/api/generated";
import { createTestQueryClient, render } from "@/test-utils";
import { API_BASE_URL, reportApiFallbacks, server } from "./msw-server";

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
  const warn = vi.spyOn(console, "warn");
  try {
    reportApiFallbacks();
    reportApiFallbacks();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      "[MSW] API requests without an explicit handler:\n  2 × GET /api/unexpected",
    );
  } finally {
    warn.mockRestore();
  }
});
