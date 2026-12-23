import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { http, HttpResponse } from "msw";
import type { AccountQuota } from "@/api/generated";
import { server } from "@/test/msw-server";
import { render, screen, waitFor, within } from "@/test-utils";
import { SidebarQuotas } from "./SidebarQuotas";

const catalog = vi.hoisted(() => ({ providers: [] as object[], profiles: {} as object }));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  Link: ({ children, onClick }: { children: ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
}));

vi.mock("@/api/agentRuntime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/agentRuntime")>()),
  useAgentCatalog: () => ({ data: { providers: catalog.providers } }),
  useAgentProfiles: (provider?: string) => ({ data: provider ? catalog.profiles : undefined }),
}));

const RESET = Math.floor(Date.now() / 1000) + 7200;

function left(percent: number): Partial<AccountQuota> {
  const window = { id: "w", duration_minutes: 300, used_percent: 100 - percent, resets_at: RESET };
  return { read_at: RESET - 7200, snapshot: { windows: [window] } };
}

/** Answers each account (`provider` or `provider/profile`), and records who asked. */
function serveQuotas(quotas: Record<string, Partial<AccountQuota>>): string[] {
  const asked: string[] = [];
  server.use(
    http.get("*/api/quotas", ({ request }) => {
      const query = new URL(request.url).searchParams;
      const provider = query.get("provider") ?? "";
      const account = [provider, query.get("profile")].filter(Boolean).join("/");
      asked.push(account);
      return HttpResponse.json({ provider, ...quotas[account] });
    }),
  );
  return asked;
}

const provider = (id: string, status = "available", extra = {}) => ({
  id,
  label: id.toUpperCase(),
  status,
  models: [],
  ...extra,
});

beforeEach(() => {
  catalog.providers = [];
  catalog.profiles = {};
});

describe("SidebarQuotas", () => {
  it("shows the share left of the installed providers that report one", async () => {
    catalog.providers = [
      provider("one"),
      provider("gone", "unavailable"),
      provider("silent"),
      provider("plugin"),
    ];
    const asked = serveQuotas({
      one: left(80),
      silent: { unavailable: "not_supported" },
      plugin: left(6),
    });
    render(<SidebarQuotas />);
    expect(await screen.findByRole("button", { name: /^ONE .*80% left/ })).toHaveTextContent("80%");
    expect(await screen.findByRole("button", { name: /^PLUGIN .*6% left/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(2));
    expect(asked.sort()).toEqual(["one", "plugin", "silent"]);
  });

  it("keeps an account it could not read, without a figure", async () => {
    catalog.providers = [provider("one")];
    serveQuotas({ one: { error: "sign in first" } });
    const { user } = render(<SidebarQuotas />);
    const row = await screen.findByRole("button", { name: "ONE limits: unavailable" });
    expect(row).toHaveTextContent("—");
    await user.click(row);
    expect(await screen.findByRole("alert")).toHaveTextContent("sign in first");
  });

  it("opens the details on hover and keeps them while the pointer is on them", async () => {
    catalog.providers = [provider("one")];
    serveQuotas({ one: left(80) });
    const { user } = render(<SidebarQuotas />);
    const row = await screen.findByRole("button", { name: /80% left/ });
    await user.hover(row);
    const refresh = await screen.findByRole("button", { name: "Refresh" });
    await user.hover(refresh);
    await new Promise((done) => setTimeout(done, 350));
    expect(refresh).toBeInTheDocument();
    await user.unhover(refresh);
    await waitFor(() => expect(refresh).not.toBeInTheDocument());
  });

  it("keeps the details open after a click until they are dismissed", async () => {
    catalog.providers = [provider("one")];
    serveQuotas({ one: left(80) });
    const { user } = render(<SidebarQuotas />);
    const row = await screen.findByRole("button", { name: /80% left/ });
    await user.hover(row);
    await screen.findByRole("button", { name: "Refresh" });
    await user.click(row);
    await user.unhover(row);
    await new Promise((done) => setTimeout(done, 350));
    expect(screen.getByRole("button", { name: "Refresh" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Refresh" })).not.toBeInTheDocument(),
    );
  });

  it("gives the focus back to the mark it was opened from with the keyboard", async () => {
    catalog.providers = [provider("one")];
    serveQuotas({ one: left(80) });
    const { user } = render(<SidebarQuotas />);
    const row = await screen.findByRole("button", { name: /80% left/ });
    row.focus();
    await user.keyboard("{Enter}");
    const panel = await screen.findByRole("dialog", { name: "ONE limits" });
    await waitFor(() => expect(panel).toContainElement(document.activeElement as HTMLElement));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(row).toHaveFocus());
  });

  it("closes the details once they lead to Settings", async () => {
    catalog.providers = [provider("one")];
    serveQuotas({ one: left(80) });
    const { user } = render(<SidebarQuotas />);
    await user.click(await screen.findByRole("button", { name: /80% left/ }));
    await user.click(await screen.findByRole("button", { name: "Limits of every account" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("reads the other profiles once the panel opens", async () => {
    catalog.providers = [provider("one", "available", { profile_capability: {} })];
    catalog.profiles = {
      profiles: [
        { id: "work", label: "Work" },
        { id: "home", label: "Home" },
      ],
    };
    const asked = serveQuotas({
      one: { profile: "work", ...left(80) },
      "one/work": left(80),
      "one/home": left(30),
    });
    const { user } = render(<SidebarQuotas />);
    const row = await screen.findByRole("button", { name: /80% left/ });
    expect(asked).toEqual(["one"]);
    await user.click(row);
    expect(await within(await screen.findByRole("dialog")).findByText("30% left")).toBeVisible();
  });

  it("takes no room when nothing is installed", () => {
    const { container } = render(<SidebarQuotas />);
    expect(container.querySelector("ul")).toBeNull();
  });
});
