import { setTimeout as nextTimer } from "node:timers/promises";
import { http, HttpResponse } from "msw";
import { expect, it, vi } from "vitest";
import {
  getListSchedulesQueryKey,
  getGetWorkspaceSettingQueryKey,
  useGetWorkspaceSetting,
} from "@/api/generated";
import { act, createTestQueryClient, screen } from "@/test-utils";
import { API_BASE_URL, server } from "@/test/msw-server";
import {
  noSessionSchedules,
  renderWithQueries,
  startPendingQuery,
  unsetSettings,
} from "./render-with-queries";

const key = "sidebar_density";
const queryKey = getGetWorkspaceSettingQueryKey(key);
const render = renderWithQueries(unsetSettings(key));

function Setting() {
  const { data } = useGetWorkspaceSetting(key);
  return <span>{data ? (data.value ?? "unset") : "loading"}</span>;
}

it("keeps a fixture across remounts but refetches on invalidation", async () => {
  const read = vi.fn(() => HttpResponse.json({ value: "compact" }));
  server.use(http.get(`${API_BASE_URL}/api/workspace/settings/${key}`, read));
  const queryClient = createTestQueryClient();
  render(<Setting />, { queryClient }).unmount();
  const view = render(<Setting />, { queryClient });
  expect(screen.getByText("unset")).toBeInTheDocument();
  expect(queryClient.isFetching()).toBe(0);
  await act(() => queryClient.invalidateQueries({ queryKey }));
  expect(await screen.findByText("compact")).toBeInTheDocument();
  expect(read).toHaveBeenCalledOnce();

  view.unmount();
  await nextTimer(0);
  expect(queryClient.getQueryData(queryKey)).toEqual({ value: "compact" });
  render(<Setting />, { queryClient }).unmount();
  expect(queryClient.getQueryData(queryKey)).toEqual({ value: "compact" });
  render(<Setting />);
  expect(screen.getByText("unset")).toBeInTheDocument();
});

it("does not replace a pending read with the fixture", async () => {
  const queryClient = createTestQueryClient();
  const finish = startPendingQuery<{ value: string }>(queryClient, queryKey);
  render(<Setting />, { queryClient });
  expect(screen.getByText("loading")).toBeInTheDocument();
  await act(() => finish({ value: "comfortable" }));
  expect(screen.getByText("comfortable")).toBeInTheDocument();
});

it.each([{ feature_id: 42 }, { project_id: 3 }])(
  "leaves schedule reads and cache lifetimes unchanged for %j",
  async (params) => {
    const client = createTestQueryClient();
    noSessionSchedules(client);
    expect(client.getQueryData(getListSchedulesQueryKey({}))).toEqual([]);
    const queryKey = getListSchedulesQueryKey(params);
    const queryFn = vi.fn(async () => [{ id: 7 }]);
    await client.fetchQuery({ queryKey, queryFn });
    await client.fetchQuery({ queryKey, queryFn });
    expect(queryFn).toHaveBeenCalledTimes(2);
    await nextTimer(0);
    expect(client.getQueryState(queryKey)).toBeUndefined();
  },
);
