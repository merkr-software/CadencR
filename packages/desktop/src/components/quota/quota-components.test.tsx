import { describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import type { AccountQuota, QuotaWindow } from "@/api/generated";
import type { AccountQuotaView } from "@/hooks/useAccountQuota";
import { server } from "@/test/msw-server";
import { render, screen, waitFor } from "@/test-utils";
import { QuotaDetails } from "./QuotaDetails";
import { QuotaPauseCard, QuotaPauseUnread } from "./QuotaPauseCard";

const NOW = Math.floor(Date.now() / 1000);

function quotaWindow(id: string, used: number | null, extra: Partial<QuotaWindow> = {}) {
  return { id, used_percent: used, resets_at: NOW + 7200, duration_minutes: 300, ...extra };
}

function view(
  quota: Partial<AccountQuota> | null,
  extra: Partial<AccountQuotaView> = {},
): AccountQuotaView {
  return {
    quota: quota && { provider: "claude", read_at: NOW, ...quota },
    isLoading: false,
    isRefreshing: false,
    error: null,
    refresh: vi.fn(),
    now: NOW,
    ...extra,
  };
}

describe("QuotaDetails", () => {
  it("tells an account without limits from an unused one", () => {
    const { unmount } = render(<QuotaDetails view={view({ unavailable: "not_applicable" })} />);
    expect(screen.getByText(/no plan limits/)).toBeInTheDocument();
    unmount();
    render(<QuotaDetails view={view({ snapshot: { windows: [quotaWindow("short", 0)] } })} />);
    expect(screen.getByText("100% left")).toBeInTheDocument();
  });

  it("shortens a credit balance the provider sends in full", () => {
    const credits = { available: true, unlimited: false, balance: "61363.3460200000" };
    render(<QuotaDetails view={view({ snapshot: { windows: [], credits } })} />);
    expect(screen.getByText(/61,363.3 left/)).toBeInTheDocument();
  });

  it("keeps the last figures and says why they are old", async () => {
    const shown = view(
      { snapshot: { windows: [quotaWindow("short", 40)] }, read_at: NOW - 3600, error: "offline" },
      { error: "offline" },
    );
    const { user } = render(<QuotaDetails view={shown} />);
    expect(screen.getByText("60% left")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/last known limits. offline/);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(shown.refresh).toHaveBeenCalled();
  });
});

describe("QuotaPauseCard", () => {
  const pause = { feature_id: 7, provider: "claude", resets_at: NOW + 7200 };

  function recordRequests(): string[] {
    const requests: string[] = [];
    server.use(
      http.post("*/api/features/7/quota-pause/resume", async ({ request }) => {
        requests.push(`resume ${JSON.stringify(await request.json())}`);
        return HttpResponse.json({});
      }),
      http.delete("*/api/features/7/quota-pause", () => {
        requests.push("dismiss");
        return HttpResponse.json({ dismissed: true });
      }),
    );
    return requests;
  }

  it("plans the resume only when the user accepts", async () => {
    const requests = recordRequests();
    const { user } = render(<QuotaPauseCard pause={pause} />);
    expect(requests).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Resume after the reset" }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).toMatch(/^resume .*Pick up where you left off/);
  });

  it("lets the user decline, and offers to resume at once after the reset", async () => {
    const requests = recordRequests();
    const { user } = render(<QuotaPauseCard pause={{ ...pause, resets_at: NOW - 60 }} />);
    expect(screen.getByRole("button", { name: "Resume now" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(requests).toEqual(["dismiss"]));
  });

  it("says when the offer could not be read, and tries again", async () => {
    const onRetry = vi.fn();
    const { user } = render(<QuotaPauseUnread retrying={false} onRetry={onRetry} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/Couldn't check/);
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});
