import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { http, HttpResponse } from "msw";
import type { AccountQuota } from "@/api/generated";
import { server } from "@/test/msw-server";
import { render, screen, waitFor, within } from "@/test-utils";
import { SidebarQuotas } from "./SidebarQuotas";

const catalog = vi.hoisted(() => ({
  providers: [] as object[],
  profiles: {} as object | undefined,
  profilesQuery: {} as object,
}));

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
  useAgentProfiles: (provider?: string) => ({
    data: provider ? catalog.profiles : undefined,
    isLoading: false,
    error: null,
    ...(provider && catalog.profilesQuery),
  }),
}));

const RESET = Math.floor(Date.now() / 1000) + 7200;

function left(percent: number): Partial<AccountQuota> {
  const window = { id: "w", duration_minutes: 300, used_percent: 100 - percent, resets_at: RESET };
  return { read_at: RESET - 7200, snapshot: { windows: [window] } };
}

function hideAccounts(...accounts: string[]): void {
  server.use(
    http.get("*/api/workspace/settings/quota_hidden_accounts", () =>
      HttpResponse.json({ value: JSON.stringify(accounts) }),
    ),
  );
}

/** The stored choices, as the service keeps them, and every value sent to it. */
function storeLimits(
  initial: string | null,
  options: { writeStatus?: number; beforeWrite?: () => Promise<void> | void } = {},
): { written: string[]; set: (value: string) => void } {
  const { writeStatus = 200, beforeWrite } = options;
  const written: string[] = [];
  let value = initial;
  const url = "*/api/workspace/settings/quota_sidebar_limits";
  server.use(
    http.get(url, () => HttpResponse.json({ value })),
    http.put(url, async ({ request }) => {
      const body = (await request.json()) as { value: string; expected_value?: string | null };
      written.push(body.value);
      await beforeWrite?.();
      if (writeStatus !== 200) {
        return HttpResponse.json({ error: "disk full" }, { status: writeStatus });
      }
      // A conditional write that lost the race answers the value that won.
      if (body.expected_value === undefined || body.expected_value === value) value = body.value;
      return HttpResponse.json({ value });
    }),
  );
  return { written, set: (next) => (value = next) };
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
  catalog.profilesQuery = {};
  hideAccounts();
  storeLimits(null);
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

  describe("with hidden accounts", () => {
    beforeEach(() => {
      catalog.providers = [provider("one", "available", { profile_capability: {} })];
      catalog.profiles = {
        active_profile: "work",
        profiles: [
          { id: "work", label: "Work" },
          { id: "home", label: "Home" },
        ],
      };
    });

    it("leaves a hidden profile out of the details, and never reads it", async () => {
      hideAccounts("one/home");
      const asked = serveQuotas({ "one/work": left(80), "one/home": left(30) });
      const { user } = render(<SidebarQuotas />);
      await user.click(await screen.findByRole("button", { name: /80% left/ }));
      const panel = await screen.findByRole("dialog");
      expect(await within(panel).findByText("80% left")).toBeVisible();
      expect(within(panel).queryByText("Home")).not.toBeInTheDocument();
      // Named, though it is the selected one: the service could select the hidden
      // one before this client hears of it.
      expect(asked).toEqual(["one/work"]);
    });

    it("stands on the first profile shown when the selected one is hidden", async () => {
      hideAccounts("one/work");
      const asked = serveQuotas({ one: left(80), "one/home": left(30) });
      render(<SidebarQuotas />);
      expect(
        await screen.findByRole("button", { name: /^ONE · Home limits: .*30% left/ }),
      ).toHaveTextContent("30%");
      expect(asked).toEqual(["one/home"]);
    });

    it.each([
      ["are loading", { isLoading: true }],
      ["could not be listed", { error: new Error("offline") }],
    ])("reads nothing of the provider while its profiles %s", async (_, query) => {
      catalog.profiles = undefined;
      catalog.profilesQuery = query;
      catalog.providers.push(provider("two"));
      hideAccounts("one/work");
      const asked = serveQuotas({ one: left(80), two: left(50) });
      render(<SidebarQuotas />);
      await screen.findByRole("button", { name: /50% left/ });
      expect(screen.getAllByRole("listitem")).toHaveLength(1);
      expect(asked).toEqual(["two"]);
    });

    it("reads nothing while the hidden accounts are unknown", async () => {
      let failed = 0;
      server.use(
        http.get("*/api/workspace/settings/quota_hidden_accounts", () => {
          failed += 1;
          return HttpResponse.json({ error: "unreadable" }, { status: 500 });
        }),
      );
      const asked = serveQuotas({ one: left(80) });
      render(<SidebarQuotas />);
      await waitFor(() => expect(failed).toBeGreaterThan(0));
      await new Promise((done) => setTimeout(done, 50));
      expect(screen.queryByRole("list")).not.toBeInTheDocument();
      expect(asked).toEqual([]);
    });

    it("drops the provider once all its accounts are hidden", async () => {
      catalog.providers.push(provider("two"), provider("three"));
      hideAccounts("one/work", "one/home", "two");
      const asked = serveQuotas({ three: left(50) });
      render(<SidebarQuotas />);
      await screen.findByRole("button", { name: /50% left/ });
      expect(screen.getAllByRole("listitem")).toHaveLength(1);
      expect(asked).toEqual(["three"]);
    });
  });

  describe("with several limits", () => {
    const session = {
      id: "five_hour",
      duration_minutes: 300,
      used_percent: 10,
      resets_at: RESET,
    };
    const weekly = { ...session, id: "seven_day", duration_minutes: 10080, used_percent: 60 };
    const limits = (...windows: object[]) =>
      ({ read_at: RESET - 7200, snapshot: { windows } }) as Partial<AccountQuota>;

    beforeEach(() => {
      catalog.providers = [provider("one"), provider("two")];
      serveQuotas({ one: limits(session, weekly), two: limits(session, weekly) });
    });

    it("shows the lowest until the user chooses another, for that provider alone", async () => {
      const { written } = storeLimits('{"other":"kept"}');
      const { user } = render(<SidebarQuotas />);
      await user.click(
        await screen.findByRole("button", { name: /^ONE .*Weekly limit, 40% left/ }),
      );
      const choice = await screen.findByRole("radiogroup", { name: "Shown in the sidebar" });
      expect(within(choice).getByRole("radio", { name: "Lowest" })).toBeChecked();
      await user.click(within(choice).getByRole("radio", { name: "5-hour limit" }));
      await waitFor(() =>
        expect(within(choice).getByRole("radio", { name: "5-hour limit" })).toBeChecked(),
      );
      expect(JSON.parse(written[0])).toEqual({ other: "kept", one: "five_hour" });
      await user.keyboard("{Escape}");
      expect(
        await screen.findByRole("button", { name: /^ONE .*5-hour limit, 90% left/ }),
      ).toHaveTextContent("90%");
      expect(screen.getByRole("button", { name: /^TWO .*40% left/ })).toBeInTheDocument();
    });

    it("goes back to the lowest", async () => {
      const { written } = storeLimits('{"one":"five_hour"}');
      const { user } = render(<SidebarQuotas />);
      await user.click(await screen.findByRole("button", { name: /^ONE .*90% left/ }));
      await user.click(await screen.findByRole("radio", { name: "Lowest" }));
      await waitFor(() => expect(written).toEqual(["{}"]));
    });

    it("forgets a limit the account no longer has", async () => {
      const { written } = storeLimits('{"one":"gone"}');
      const { user } = render(<SidebarQuotas />);
      await user.click(
        await screen.findByRole("button", { name: /^ONE .*Weekly limit, 40% left/ }),
      );
      const lowest = await screen.findByRole("radio", { name: "Lowest" });
      expect(lowest).toBeChecked();
      await user.click(lowest);
      await waitFor(() => expect(written).toEqual(["{}"]));
    });

    it("moves with the arrows, and changes only on Enter", async () => {
      const { written } = storeLimits(null);
      const { user } = render(<SidebarQuotas />);
      await user.click(await screen.findByRole("button", { name: /^ONE .*40% left/ }));
      (await screen.findByRole("radio", { name: "Lowest" })).focus();
      await user.keyboard("{ArrowRight}");
      expect(screen.getByRole("radio", { name: "5-hour limit" })).toHaveFocus();
      expect(written).toEqual([]);
      await user.keyboard("{Enter}");
      await waitFor(() => expect(written).toEqual(['{"one":"five_hour"}']));
    });

    it("keeps the confirmed choice when the write fails", async () => {
      const { written } = storeLimits(null, { writeStatus: 500 });
      const { user } = render(<SidebarQuotas />);
      await user.click(await screen.findByRole("button", { name: /^ONE .*40% left/ }));
      await user.click(await screen.findByRole("radio", { name: "5-hour limit" }));
      await waitFor(() => expect(written.length).toBeGreaterThan(0));
      await waitFor(() =>
        expect(screen.getByRole("radiogroup")).toHaveAttribute("aria-busy", "false"),
      );
      expect(screen.getByRole("radio", { name: "Lowest" })).toBeChecked();
      // In the panel itself, which covers the toast.
      expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save your choice");
    });

    it("takes a change back while it is being saved", async () => {
      let release = (): void => {};
      const held = new Promise<void>((done) => (release = done));
      const { written } = storeLimits(null, { beforeWrite: () => held });
      const { user } = render(<SidebarQuotas />);
      await user.click(await screen.findByRole("button", { name: /^ONE .*40% left/ }));
      await user.click(await screen.findByRole("radio", { name: "5-hour limit" }));
      await waitFor(() => expect(written).toHaveLength(1));
      await user.click(screen.getByRole("radio", { name: "Lowest" }));
      release();
      await waitFor(() => expect(written).toEqual(['{"one":"five_hour"}', "{}"]));
      await waitFor(() => expect(screen.getByRole("radio", { name: "Lowest" })).toBeChecked());
    });

    it("keeps what another window chose meanwhile", async () => {
      let raced = false;
      const stored = storeLimits(null, {
        beforeWrite: () => {
          if (!raced) stored.set('{"two":"five_hour"}');
          raced = true;
        },
      });
      const { user } = render(<SidebarQuotas />);
      await user.click(await screen.findByRole("button", { name: /^ONE .*40% left/ }));
      await user.click(await screen.findByRole("radio", { name: "5-hour limit" }));
      await waitFor(() => expect(stored.written).toHaveLength(2));
      expect(JSON.parse(stored.written[1])).toEqual({ one: "five_hour", two: "five_hour" });
      expect(await screen.findByRole("radio", { name: "5-hour limit" })).toBeChecked();
    });

    it("waits for the stored choice before it shows a figure or takes a change", async () => {
      let answer = (): void => {};
      const held = new Promise<void>((done) => (answer = done));
      server.use(
        http.get("*/api/workspace/settings/quota_sidebar_limits", async () => {
          await held;
          return HttpResponse.json({ value: '{"one":"five_hour"}' });
        }),
      );
      const { user } = render(<SidebarQuotas />);
      const mark = await screen.findByRole("button", { name: "ONE limits: Reading limits" });
      await user.click(mark);
      const option = await screen.findByRole("radio", { name: "5-hour limit" });
      expect(option).toBeDisabled();
      expect(screen.getByRole("radio", { name: "Lowest" })).not.toBeChecked();
      answer();
      await waitFor(() => expect(option).toBeChecked());
      expect(option).toBeEnabled();
      expect(mark).toHaveTextContent("90%");
    });

    it("names the chosen limit when its figure is unknown", async () => {
      storeLimits('{"one":"five_hour"}');
      serveQuotas({ one: limits({ ...session, used_percent: null }, weekly) });
      render(<SidebarQuotas />);
      expect(
        await screen.findByRole("button", { name: "ONE limits: 5-hour limit, Unknown" }),
      ).toHaveTextContent("—");
    });

    it("says so, and offers no change, when the choice can't be read", async () => {
      server.use(
        http.get("*/api/workspace/settings/quota_sidebar_limits", () =>
          HttpResponse.json({ error: "unreadable" }, { status: 500 }),
        ),
      );
      const { user } = render(<SidebarQuotas />);
      await user.click(await screen.findByRole("button", { name: /^ONE .*40% left/ }));
      expect(await screen.findByRole("alert")).toHaveTextContent("which limit you chose");
      expect(screen.getByRole("radio", { name: "5-hour limit" })).toBeDisabled();
    });

    it("tells when a limit it doesn't show stops the account", async () => {
      storeLimits('{"one":"five_hour"}');
      const full = { ...weekly, used_percent: 100, reached: true };
      serveQuotas({ one: limits(session, full) });
      render(<SidebarQuotas />);
      const mark = await screen.findByRole("button", {
        name: "ONE limits: 5-hour limit, 90% left, Weekly limit, Limit reached",
      });
      expect(mark.querySelector("[data-quota-blocked]")).not.toBeNull();
    });

    it("marks a limit used too fast to last until its reset, and no other pace", async () => {
      // 3 of the 5 hours have gone.
      serveQuotas({ one: limits({ ...session, used_percent: 85 }), two: limits(session) });
      render(<SidebarQuotas />);
      const fast = await screen.findByRole("button", {
        name: "ONE limits: 5-hour limit, 15% left, too fast to last until the reset",
      });
      expect(fast.querySelector("[data-quota-fast]")).not.toBeNull();
      const slow = await screen.findByRole("button", {
        name: "TWO limits: 5-hour limit, 90% left",
      });
      expect(slow.querySelector("[data-quota-fast]")).toBeNull();
    });

    it("leaves the pace out once another limit stops the account", async () => {
      storeLimits('{"one":"five_hour"}');
      const full = { ...weekly, used_percent: 100, reached: true };
      serveQuotas({ one: limits({ ...session, used_percent: 85 }, full) });
      render(<SidebarQuotas />);
      const mark = await screen.findByRole("button", { name: /15% left, Weekly limit, Limit re/ });
      expect(mark.querySelector("[data-quota-blocked]")).not.toBeNull();
      expect(mark.querySelector("[data-quota-fast]")).toBeNull();
    });

    it("has nothing to choose with a single limit", async () => {
      serveQuotas({ one: limits(session) });
      const { user } = render(<SidebarQuotas />);
      await user.click(await screen.findByRole("button", { name: /^ONE .*90% left/ }));
      await screen.findByRole("button", { name: "Refresh" });
      expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
    });
  });

  it("takes no room when nothing is installed", () => {
    const { container } = render(<SidebarQuotas />);
    expect(container.querySelector("ul")).toBeNull();
  });
});
