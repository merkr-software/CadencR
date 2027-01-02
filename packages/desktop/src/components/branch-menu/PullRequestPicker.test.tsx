import { beforeEach, describe, expect, it, vi } from "vitest";
import { AxiosError, AxiosHeaders } from "axios";

import type { PrSummary } from "@/api/generated";
import { render, screen } from "@/test-utils";
import { usePrStatusStore } from "@/stores/usePrStatusStore";
import { PullRequestPicker } from "./PullRequestPicker";

const mocks = vi.hoisted(() => ({
  open: {} as Record<string, unknown>,
  refetch: vi.fn(),
  link: vi.fn(),
  navigate: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => mocks.navigate,
}));
vi.mock("@/lib/toast", () => ({ toast: { error: mocks.toastError } }));
vi.mock("@/api/generated", () => ({
  useListOpenPrs: () => mocks.open,
  useLinkPullRequest: () => ({ mutateAsync: mocks.link }),
}));
// jsdom lays nothing out: every row is rendered.
vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    totalCount,
    itemContent,
  }: {
    totalCount: number;
    itemContent: (index: number) => React.ReactNode;
  }) => (
    <div>
      {Array.from({ length: totalCount }, (_, index) => (
        <div key={index}>{itemContent(index)}</div>
      ))}
    </div>
  ),
}));

function pr(number: number, title: string, source: string): PrSummary {
  return {
    number,
    title,
    body_markdown: "",
    state: "open",
    url: `https://forge.test/acme/shop/pull/${number}`,
    source_branch: source,
    target_branch: "main",
    head_sha: "abc",
    review_state: "none",
    author: { username: "me" },
    updated_at: "2026-12-30T00:00:00Z",
    pr_label: "Pull request",
  };
}

function apiError(code: string, error: string): AxiosError {
  const config = { headers: new AxiosHeaders() };
  return new AxiosError("failed", "ERR", config, null, {
    status: 400,
    statusText: "",
    headers: {},
    config,
    data: { error, code },
  });
}

const search = (): HTMLElement => screen.getByPlaceholderText("Title, branch, number or link…");

function setup() {
  const onAttached = vi.fn();
  return { onAttached, ...render(<PullRequestPicker featureId={7} onAttached={onAttached} />) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.link.mockResolvedValue(pr(12, "Cart", "feature/cart"));
  mocks.open = {
    data: [pr(12, "Keep the cart", "feature/cart"), pr(13, "Fix the login", "fix/login")],
    isPending: false,
    isError: false,
    refetch: mocks.refetch,
  };
  usePrStatusStore.setState({ byFeature: {}, latestFetchedAtByFeature: {} });
});

describe("PullRequestPicker", () => {
  it("finds an open pull request by its branch and attaches it", async () => {
    const { user, onAttached } = setup();
    await user.type(search(), "login");
    expect(screen.queryByText("Keep the cart")).toBeNull();
    await user.click(screen.getByRole("button", { name: /#13 Fix the login/ }));
    expect(mocks.link).toHaveBeenCalledWith({ id: 7, data: { pr_number: 13, url: null } });
    expect(onAttached).toHaveBeenCalledOnce();
  });

  it("does not attach twice what the conversation already has", () => {
    usePrStatusStore.getState().setStatus({
      feature_id: 7,
      fetched_at: 1,
      setup_required: false,
      pr: pr(12, "Keep the cart", "feature/cart"),
    });
    setup();
    const row = screen.getByRole("button", { name: /#12 Keep the cart/ });
    expect(row).toBeDisabled();
    expect(row).toHaveTextContent("attached");
  });

  it("attaches by number one the list does not have", async () => {
    const { user } = setup();
    await user.type(search(), "#98{Enter}");
    expect(mocks.link).toHaveBeenCalledWith({ id: 7, data: { pr_number: 98, url: null } });
  });

  it.each(["#12", "12", "https://forge.test/acme/shop/pull/12"])(
    "never takes #120 for %s",
    async (typed) => {
      const longer = pr(120, "Another cart", "feature/cart-2");
      mocks.open = { ...mocks.open, data: [longer, pr(12, "Keep the cart", "feature/cart")] };
      const { user, unmount } = setup();
      await user.click(search());
      await user.paste(typed);
      await user.keyboard("{Enter}");
      expect(mocks.link).toHaveBeenCalledExactlyOnceWith({
        id: 7,
        data: { pr_number: 12, url: null },
      });
      unmount();

      // Closed, so not listed: Enter still means #12.
      mocks.link.mockClear();
      mocks.open = { ...mocks.open, data: [longer] };
      const again = setup();
      await again.user.click(search());
      await again.user.paste(typed);
      await again.user.keyboard("{Enter}");
      expect(mocks.link).toHaveBeenCalledOnce();
      expect(mocks.link.mock.lastCall?.[0].data.pr_number).toBe(12);
    },
  );

  it("searches a bare number in titles and branches too, below the number itself", async () => {
    mocks.open = {
      ...mocks.open,
      data: [pr(12, "Keep the cart", "feature/cart"), pr(41, "Header", "feature-3378")],
    };
    const { user } = setup();
    await user.type(search(), "3378");
    expect(screen.getByRole("button", { name: "Attach #3378" })).toBeInTheDocument();
    expect(screen.queryByText("Keep the cart")).toBeNull();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(mocks.link).toHaveBeenCalledExactlyOnceWith({
      id: 7,
      data: { pr_number: 41, url: null },
    });
  });

  it("offers only what #12 names", async () => {
    mocks.open = { ...mocks.open, data: [pr(120, "Another cart", "feature/cart-2")] };
    const { user } = setup();
    await user.type(search(), "#12");
    expect(screen.queryByText("Another cart")).toBeNull();
  });

  it("attaches a pasted link, which the service compares with this repository", async () => {
    const { user } = setup();
    await user.click(search());
    await user.paste("https://forge.test/acme/shop/pull/98/files");
    await user.click(screen.getByRole("button", { name: "Attach #98" }));
    expect(mocks.link).toHaveBeenCalledWith({
      id: 7,
      data: { pr_number: 98, url: "https://forge.test/acme/shop/pull/98" },
    });
  });

  it("says that a link belongs to another repository, even when its number is in the list", async () => {
    mocks.link.mockRejectedValue(apiError("PR_OTHER_REPOSITORY", "This link belongs elsewhere"));
    const { user, onAttached } = setup();
    await user.click(search());
    await user.paste("https://forge.test/acme/other/pull/12");
    expect(screen.queryByText("Keep the cart")).toBeNull();
    await user.keyboard("{Enter}");
    expect(mocks.link).toHaveBeenCalledWith({
      id: 7,
      data: { pr_number: 12, url: "https://forge.test/acme/other/pull/12" },
    });
    expect(onAttached).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledWith("This link belongs to another repository.", {
      scope: { featureId: 7 },
    });
  });

  it("leads to the settings while the forge is not connected", async () => {
    mocks.open = {
      isPending: false,
      isError: true,
      error: apiError("PR_FORGE_SETUP", "Connect this forge in Settings first"),
      refetch: mocks.refetch,
    };
    const { user } = setup();
    expect(screen.getByRole("alert")).toHaveTextContent("Connect this forge in Settings first");
    await user.click(screen.getByRole("button", { name: "Connect a provider" }));
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/settings",
      search: { section: "git-remotes" },
    });
  });

  it("retries a list that failed", async () => {
    mocks.open = {
      isPending: false,
      isError: true,
      error: apiError("PR_FORGE_FAILED", "The forge did not answer"),
      refetch: mocks.refetch,
    };
    const { user } = setup();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(mocks.refetch).toHaveBeenCalledOnce();
  });
});
