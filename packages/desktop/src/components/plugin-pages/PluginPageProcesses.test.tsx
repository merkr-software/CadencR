import type { ReactNode } from "react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PluginPageProcess } from "@/api/generated";
import { pluginTabSummary } from "@/components/plugin-tabs/plugin-tab-fixtures";
import { refreshPageProcesses } from "@/hooks/usePluginPageProcesses";
import type { PluginPageSummary } from "@/hooks/usePluginPages";
import { handleAppEnvelope } from "@/stores/session-status-handlers";
import { queryClient } from "@/lib/queryClient";
import { act, render, screen, waitFor, within } from "@/test-utils";

import { PluginPageProcesses } from "./PluginPageProcesses";
import { PluginPageSidebarLinks } from "./PluginPageSidebarLinks";

const mocks = vi.hoisted(() => ({
  processes: [] as PluginPageProcess[],
  offline: false,
  pages: [] as PluginPageSummary[],
  read: vi.fn(),
  stop: vi.fn(),
}));

vi.mock("@/api/generated", async (importOriginal) => {
  const { useMutation, useQuery } = await import("@tanstack/react-query");
  const original = await importOriginal<typeof import("@/api/generated")>();
  return {
    ...original,
    usePluginPageProcesses: (id: string, options: { query: object }) =>
      useQuery({
        ...options.query,
        queryKey: original.getPluginPageProcessesQueryKey(id),
        queryFn: () => {
          mocks.read(id);
          if (mocks.offline) throw new Error("offline");
          return structuredClone(mocks.processes);
        },
      }),
    usePluginPageStopProcess: (options: { mutation: object }) =>
      useMutation({ ...options.mutation, mutationFn: mocks.stop }),
  };
});
vi.mock("@/hooks/usePluginPages", () => ({ useOpenablePluginPages: () => mocks.pages }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="#page">{children}</a>,
  useRouterState: () => false,
}));

function process(id: string, changes: Partial<PluginPageProcess> = {}): PluginPageProcess {
  return {
    id,
    program: "aws",
    args: ["ssm", id],
    pid: 42,
    state: "running",
    started_at: new Date().toISOString(),
    output: [],
    ...changes,
  };
}

function page(longRunning: boolean): PluginPageSummary {
  const commands = [{ program: "aws", long_running: longRunning }];
  return { ...pluginTabSummary({ id: "ec2", commands }), page: { label: "Servers" } };
}

beforeEach(() => {
  vi.clearAllMocks();
  queryClient.clear();
  mocks.processes = [];
  mocks.offline = false;
  mocks.pages = [page(true)];
});

describe("PluginPageProcesses", () => {
  it("shows each command with its output, and stops the one the user picks", async () => {
    mocks.processes = [
      process("db", { output: ["Port 5432 opened"] }),
      process("web", { state: "exited", end_reason: "exited", exit_code: 255 }),
      process("old", { state: "exited", end_reason: "revoked" }),
    ];
    mocks.stop.mockResolvedValue(undefined);
    render(<PluginPageProcesses summary={page(true)} />);
    const list = await screen.findByRole("list", { name: "In the background" });
    expect(within(list).getByText(/^Running as process 42, started/)).toBeInTheDocument();
    expect(within(list).getByLabelText("Output of aws ssm db")).toHaveTextContent(
      "Port 5432 opened",
    );
    expect(within(list).getByText(/exit code 255/)).toBeInTheDocument();
    expect(within(list).getByText(/the page was turned off/)).toBeInTheDocument();
    expect(within(list).getAllByRole("button")).toHaveLength(1);
    await userEvent.click(within(list).getByRole("button", { name: "Stop aws ssm db" }));
    expect(mocks.stop).toHaveBeenCalledWith({ id: "ec2", processId: "db" }, expect.anything());
  });

  it("offers no second stop to a command that is stopping", async () => {
    mocks.processes = [process("db", { state: "stopping" })];
    render(<PluginPageProcesses summary={page(true)} />);
    expect(await screen.findByText("Stopping…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop aws ssm db" })).toBeDisabled();
  });

  it("says when part of a command may still run", async () => {
    mocks.processes = [process("db", { state: "exited", end_reason: "stop_failed" })];
    render(<PluginPageProcesses summary={page(true)} />);
    expect(await screen.findByText(/may still run \(process 42\)/)).toBeInTheDocument();
  });

  it("keeps the list, and Stop, when a later read fails", async () => {
    mocks.processes = [process("db")];
    render(<PluginPageProcesses summary={page(true)} />, { queryClient });
    await screen.findByRole("button", { name: "Stop aws ssm db" });
    mocks.offline = true;
    await act(() => refreshPageProcesses("ec2"));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop aws ssm db" })).toBeEnabled();
  });

  it("says so when nothing runs", async () => {
    render(<PluginPageProcesses summary={page(true)} />);
    expect(await screen.findByText("This page keeps nothing running.")).toBeInTheDocument();
  });
});

describe("the sidebar entry of a page", () => {
  it("counts what the page keeps running, and follows the service", async () => {
    mocks.processes = [process("db"), process("web", { state: "exited" })];
    render(<PluginPageSidebarLinks />, { queryClient });
    const one = "1 command running in the background";
    expect(await screen.findByRole("img", { name: one })).toBeInTheDocument();
    mocks.processes = [];
    act(() => {
      handleAppEnvelope("app", "page_processes_changed", { plugin_id: "ec2" });
    });
    await waitFor(() => expect(screen.queryByRole("img", { name: one })).toBeNull());
    mocks.read.mockClear();
    await act(() => refreshPageProcesses("other"));
    expect(mocks.read).not.toHaveBeenCalled();
    // A lagged stream names no page: read every one.
    await act(() => refreshPageProcesses(undefined));
    expect(mocks.read).toHaveBeenCalledWith("ec2");
  });

  it("counts nothing once the page no longer declares such a command", async () => {
    mocks.processes = [process("db")];
    const { rerender } = render(<PluginPageSidebarLinks />, { queryClient });
    expect(await screen.findByRole("img")).toBeInTheDocument();
    mocks.pages = [page(false)];
    rerender(<PluginPageSidebarLinks key="updated" />);
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("asks nothing for a page that declares no such command", () => {
    mocks.pages = [page(false)];
    render(<PluginPageSidebarLinks />, { queryClient });
    expect(mocks.read).not.toHaveBeenCalled();
  });
});
