import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import type { CloneJob, CloneProjectRequest } from "@/api/generated";
import { server } from "@/test/msw-server";
import { CloneProjectDialog } from "./CloneProjectDialog";

const project = {
  id: 3,
  name: "tool",
  path: "/data/projects/github.com/acme/tool",
  created_at: "2026-12-11",
  path_missing: false,
  origin_url: "git@github.com:acme/tool.git",
  origin_identity: "github.com/acme/tool",
};

function job(patch: Partial<CloneJob>): CloneJob {
  return {
    job_id: "job-1",
    remote_url: "git@github.com:acme/tool.git",
    identity: "github.com/acme/tool",
    destination: project.path,
    status: "running",
    progress: {
      stage: "receiving",
      percent: 40,
      received_bytes: 1_048_576,
      bytes_per_second: 2_097_152,
    },
    ...patch,
  };
}

function renderDialog() {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const onClose = vi.fn();
  const onCloned = vi.fn();
  render(<CloneProjectDialog onClose={onClose} onCloned={onCloned} />, { wrapper });
  return { onClose, onCloned };
}

function serveJobs(polls: CloneJob[]) {
  const requests: CloneProjectRequest[] = [];
  server.use(
    http.post("*/api/projects/clone", async ({ request }) => {
      requests.push((await request.json()) as CloneProjectRequest);
      return HttpResponse.json(job({}));
    }),
    http.get("*/api/projects/clone-jobs/job-1", () =>
      HttpResponse.json(polls.length > 1 ? polls.shift() : polls[0]),
    ),
  );
  return requests;
}

function typeUrlAndClone() {
  fireEvent.change(screen.getByLabelText("Repository URL"), {
    target: { value: " git@github.com:acme/tool.git " },
  });
  fireEvent.click(screen.getByRole("button", { name: "Clone" }));
}

describe("CloneProjectDialog", () => {
  it("shows the clone's progress, then hands the project over", async () => {
    const requests = serveJobs([job({}), job({ status: "succeeded", outcome: "cloned", project })]);
    const { onCloned } = renderDialog();
    typeUrlAndClone();

    expect(await screen.findByText("Receiving objects · 40%")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel clone" })).toBeEnabled();
    await waitFor(() => expect(onCloned).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(onCloned.mock.calls[0]?.[0]).toMatchObject({ id: 3 });
    expect(requests).toEqual([{ remote_url: "git@github.com:acme/tool.git" }]);
  });

  it("explains a failure and offers retry and the git command", async () => {
    serveJobs([
      job({
        status: "failed",
        error: {
          code: "auth_failed",
          detail: "ssh_key",
          message: "github.com refused this machine's SSH keys.",
          hint: "",
          raw_output: "git@github.com: Permission denied (publickey).",
          git_command: "git clone --progress -- git@github.com:acme/tool.git /d",
        },
      }),
    ]);
    renderDialog();
    typeUrlAndClone();

    expect(
      await screen.findByText("The host refused this machine's credentials"),
    ).toBeInTheDocument();
    expect(screen.getByText(/ssh-add/)).toBeInTheDocument();
    expect(screen.queryByText(/Permission denied/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Git output" }));
    expect(screen.getByText(/Permission denied/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy git command" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Clone" })).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
  });

  it("cancels through the service and shows the cancelled card", async () => {
    let cancelled = false;
    serveJobs([job({})]);
    server.use(
      http.delete("*/api/projects/clone-jobs/job-1", () => {
        cancelled = true;
        return HttpResponse.json(job({}));
      }),
      http.get("*/api/projects/clone-jobs/job-1", () =>
        HttpResponse.json(
          cancelled
            ? job({
                status: "cancelled",
                error: {
                  code: "cancelled",
                  detail: null,
                  message: "The clone was cancelled.",
                  hint: "",
                  raw_output: "",
                  git_command: "git clone --progress -- x /d",
                },
              })
            : job({}),
        ),
      ),
    );
    renderDialog();
    typeUrlAndClone();

    fireEvent.click(await screen.findByRole("button", { name: "Cancel clone" }));
    expect(
      await screen.findByText("The clone was cancelled", undefined, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(cancelled).toBe(true);
    for (const close of screen.getAllByRole("button", { name: "Close" }))
      expect(close).toBeEnabled();
  });

  it("lets go of a job the service lost", async () => {
    let polls = 0;
    serveJobs([job({})]);
    server.use(
      http.get("*/api/projects/clone-jobs/job-1", () => {
        polls += 1;
        return HttpResponse.json({ error: "gone", code: "NOT_FOUND" }, { status: 404 });
      }),
    );
    const { onClose } = renderDialog();
    typeUrlAndClone();

    expect(
      await screen.findByText(/lost track of this clone/, undefined, { timeout: 3000 }),
    ).toBeInTheDocument();
    const seen = polls;
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(polls).toBe(seen);
    const closes = screen.getAllByRole("button", { name: "Close" });
    fireEvent.click(closes[closes.length - 1] as HTMLElement);
    expect(onClose).toHaveBeenCalled();
  });

  it("keeps the job through a polling outage and lets the dialog close meanwhile", async () => {
    let outage = false;
    serveJobs([job({})]);
    server.use(
      http.get("*/api/projects/clone-jobs/job-1", () =>
        outage
          ? HttpResponse.json({ error: "down", code: "INTERNAL" }, { status: 503 })
          : HttpResponse.json(job({ progress: { stage: "receiving", percent: 60 } })),
      ),
    );
    const { onClose } = renderDialog();
    typeUrlAndClone();
    expect(await screen.findByText("Receiving objects · 60%")).toBeInTheDocument();
    // Only the dialog's own ✕, which holds while git runs.
    const closes = () => screen.queryAllByRole("button", { name: "Close" });
    expect(closes()).toHaveLength(1);

    outage = true;
    expect(
      await screen.findByText(/cannot reach this clone/, undefined, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(screen.getByText("Receiving objects · 60%")).toBeInTheDocument();
    expect(closes()).toHaveLength(2);
    expect(closes()[1]).toBeEnabled();

    outage = false;
    await waitFor(() => expect(screen.queryByText(/cannot reach this clone/)).toBeNull(), {
      timeout: 3000,
    });
    expect(closes()).toHaveLength(1);
    fireEvent.click(closes()[0] as HTMLElement);
    expect(onClose).not.toHaveBeenCalled();

    outage = true;
    await screen.findByText(/cannot reach this clone/, undefined, { timeout: 3000 });
    fireEvent.click(closes()[0] as HTMLElement);
    expect(onClose).toHaveBeenCalled();
  });

  it("shows a refused start as a typed error card", async () => {
    server.use(
      http.post("*/api/projects/clone", () =>
        HttpResponse.json(
          {
            error: "The clone folder already holds another repository.",
            code: "CLONE_DESTINATION_CONFLICT",
            details: {
              code: "destination_conflict",
              detail: "other_repository",
              message: "The clone folder already holds another repository.",
              hint: "Move or delete that folder, then retry.",
              raw_output: "",
              git_command: "git clone --progress -- x /d",
            },
          },
          { status: 409 },
        ),
      ),
    );
    renderDialog();
    typeUrlAndClone();
    expect(
      await screen.findByText("The clone folder already holds something else"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Git output" })).toBeNull();
  });
});
