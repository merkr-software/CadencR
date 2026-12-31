import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginTabSummary } from "@/api/generated";
import { serviceError, tabFixture } from "./custom-tabs-fixtures";
import { useCustomTabEnablement } from "./useCustomTabEnablement";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  consent: vi.fn(),
  enable: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/lib/toast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/toast")>();
  return { ...actual, toast: Object.assign(vi.fn(), actual.toast, { error: mocks.toastError }) };
});
vi.mock("@/lib/plugin-tabs/live-instances", () => ({ refreshPluginTabsOrToast: async () => {} }));
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  getPluginTabGetQueryOptions: (id: string) => ({ queryKey: [id], queryFn: () => mocks.read(id) }),
  usePluginTabConsent: () => ({ mutateAsync: mocks.consent, isPending: false }),
  usePluginTabSetEnablement: () => ({ mutateAsync: mocks.enable, isPending: false }),
}));

const page = (id: string, required = true): PluginTabSummary =>
  tabFixture({
    id,
    name: id,
    page: { label: id },
    enablement: { global: null, project: null, effective: false, consent_required: required },
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.read.mockImplementation(async (id: string) => page(id));
  mocks.consent.mockResolvedValue({});
  mocks.enable.mockResolvedValue({});
});
afterEach(cleanup);

describe("the pages just installed", () => {
  const open = () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useCustomTabEnablement(), { wrapper });
    return {
      result,
      asked: () => result.current.request?.tab.id,
      asks: (id: string) => waitFor(() => expect(result.current.request?.tab.id).toBe(id)),
    };
  };
  const turnedOn = () => mocks.enable.mock.calls.map(([call]) => call.id);

  it("wait for the question that is open, and outlive its refusal", async () => {
    const { result, asks } = open();
    act(() => result.current.review(page("other")));
    const question = result.current.request;
    await act(async () => result.current.turnOnInstalled(["one"]));
    expect(result.current.request).toBe(question);
    act(() => result.current.cancel());
    await asks("one");
    expect(result.current.request?.unprompted).toBe(true);
  });

  it("are asked about after an answer that was being recorded when they came", async () => {
    let record = () => {};
    mocks.consent.mockReturnValueOnce(new Promise<void>((resolve) => (record = resolve)));
    const { result, asks } = open();
    act(() => result.current.change(page("other"), null, true));
    act(() => result.current.accept(false));
    await act(async () => result.current.turnOnInstalled(["one"]));
    await act(async () => record());
    await asks("one");
    expect(turnedOn()).toEqual(["other"]);
  });

  it("are all asked about when the first answer has to be given twice", async () => {
    mocks.enable.mockRejectedValueOnce(
      serviceError(409, "PLUGIN_TAB_CONSENT_REQUIRED", "changed meanwhile"),
    );
    const { result, asked, asks } = open();
    act(() => result.current.turnOnInstalled(["one", "two"]));
    await asks("one");
    await act(async () => result.current.accept(false));
    expect(asked()).toBe("one");
    expect(mocks.read).not.toHaveBeenCalledWith("two");
    await act(async () => result.current.accept(false));
    await asks("two");
    expect(turnedOn()).toEqual(["one", "one"]);
  });

  it("keep their question when the one before was cancelled while it was read again", async () => {
    mocks.consent.mockRejectedValueOnce(serviceError(409, "PLUGIN_TAB_CONSENT_STALE", "changed"));
    const { result, asked, asks } = open();
    act(() => result.current.review(page("other")));
    await act(async () => result.current.turnOnInstalled(["one"]));
    let read = () => {};
    mocks.read.mockReturnValueOnce(new Promise((resolve) => (read = () => resolve(page("other")))));
    await act(async () => result.current.accept(false));
    act(() => result.current.cancel());
    await asks("one");
    await act(async () => read());
    expect(asked()).toBe("one");
  });

  it("are declined with their plugin's first one, not with another install's", async () => {
    const { result, asks } = open();
    act(() => result.current.turnOnInstalled(["one", "two"]));
    await asks("one");
    act(() => result.current.turnOnInstalled(["three"]));
    act(() => result.current.cancel());
    await asks("three");
    expect(mocks.read).not.toHaveBeenCalledWith("two");
    expect(turnedOn()).toEqual([]);
  });

  it("go on past one that could not be turned on, which is reported", async () => {
    mocks.read.mockImplementation(async (id: string) => page(id, false));
    mocks.enable.mockRejectedValueOnce(serviceError(500, "INTERNAL", "disk full"));
    const { result } = open();
    await act(async () => result.current.turnOnInstalled(["one", "two"]));
    await waitFor(() => expect(turnedOn()).toEqual(["one", "two"]));
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(result.current.request).toBeNull();
  });
});
