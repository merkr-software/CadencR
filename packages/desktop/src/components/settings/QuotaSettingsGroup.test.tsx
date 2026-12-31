import { beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { toast } from "@/lib/toast";
import { server } from "@/test/msw-server";
import { render, screen, waitFor } from "@/test-utils";
import { QuotaSettingsGroup } from "./QuotaSettingsGroup";

const PROFILES = {
  active_profile: "work",
  profiles: [
    { id: "work", label: "Work" },
    { id: "home", label: "Home" },
  ],
};
const profiles = vi.hoisted(() => ({ query: {} as object }));

vi.mock("@/api/agentRuntime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/agentRuntime")>()),
  useAgentCatalog: () => ({
    data: {
      providers: [
        { id: "one", label: "One", status: "available", models: [], profile_capability: {} },
      ],
    },
  }),
  useAgentProfiles: () => profiles.query,
}));

const SETTING = "*/api/workspace/settings/quota_hidden_accounts";

/** A settings store of one key, and the profiles whose limits were read. */
function serve(initial: string[]) {
  let value = JSON.stringify(initial);
  const asked: (string | null)[] = [];
  server.use(
    http.get("*/api/quotas", ({ request }) => {
      const profile = new URL(request.url).searchParams.get("profile");
      asked.push(profile);
      const used = profile === "home" ? 70 : 20;
      return HttpResponse.json({
        provider: "one",
        read_at: Math.floor(Date.now() / 1000),
        snapshot: { windows: [{ id: "w", duration_minutes: 300, used_percent: used }] },
      });
    }),
    http.get(SETTING, () => HttpResponse.json({ value })),
    http.put(SETTING, async ({ request }) => {
      ({ value } = (await request.json()) as { value: string });
      return HttpResponse.json({ value });
    }),
  );
  return { asked, saved: () => JSON.parse(value) as string[] };
}

const switchOf = (account: string) =>
  screen.findByRole("switch", { name: `Show the limits of ${account}` });

beforeEach(() => {
  profiles.query = { data: PROFILES };
});

describe("QuotaSettingsGroup", () => {
  it("hides one profile's limits, beside those already hidden", async () => {
    const { saved } = serve(["other"]);
    const { user } = render(<QuotaSettingsGroup />);
    expect(await screen.findByText("30% left")).toBeInTheDocument();
    const home = await switchOf("One · Home");
    await user.click(home);
    await waitFor(() => expect(home).not.toBeChecked());
    expect(saved()).toEqual(["other", "one/home"]);
    expect(screen.queryByText("30% left")).not.toBeInTheDocument();
    expect(screen.getByText("80% left")).toBeInTheDocument();
    expect(await switchOf("One · Work")).toBeChecked();
  });

  it("reads a hidden account only once it is shown again", async () => {
    const { asked, saved } = serve(["one/home"]);
    const { user } = render(<QuotaSettingsGroup />);
    expect(await screen.findByText("80% left")).toBeInTheDocument();
    expect(asked).toEqual(["work"]);
    await user.click(await switchOf("One · Home"));
    expect(await screen.findByText("30% left")).toBeInTheDocument();
    expect(saved()).toEqual([]);
  });

  it("asks for a lone profile as the sidebar does, and hides it by its id", async () => {
    profiles.query = { data: { ...PROFILES, profiles: PROFILES.profiles.slice(0, 1) } };
    const { asked, saved } = serve([]);
    const { user } = render(<QuotaSettingsGroup />);
    expect(await screen.findByText("80% left")).toBeInTheDocument();
    expect(asked).toEqual([null]);
    await user.click(await switchOf("One"));
    await waitFor(() => expect(saved()).toEqual(["one/work"]));
  });

  it("has no switch for an account that reports no limits", async () => {
    serve([]);
    server.use(
      http.get("*/api/quotas", () =>
        HttpResponse.json({ provider: "one", unavailable: "not_supported" }),
      ),
    );
    render(<QuotaSettingsGroup />);
    await waitFor(() => expect(screen.getAllByText(/doesn't report its limits/)).toHaveLength(2));
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });

  it("keeps the limits shown and says so when the choice can't be saved", async () => {
    const error = vi.spyOn(toast, "error");
    serve([]);
    server.use(http.put(SETTING, () => HttpResponse.json({ error: "disk full" }, { status: 500 })));
    const { user } = render(<QuotaSettingsGroup />);
    const home = await switchOf("One · Home");
    await user.click(home);
    await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining("disk full")));
    await waitFor(() => expect(home).toBeEnabled());
    expect(home).toBeChecked();
  });

  it("reads no account while the hidden ones can't be read", async () => {
    const { asked } = serve([]);
    server.use(http.get(SETTING, () => HttpResponse.json({ error: "bad file" }, { status: 400 })));
    render(<QuotaSettingsGroup />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/accounts are hidden.*bad file/);
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(asked).toEqual([]);
  });

  it("says when the profiles can't be listed", async () => {
    profiles.query = { data: undefined, error: new Error("offline") };
    const { asked } = serve([]);
    render(<QuotaSettingsGroup />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't list the profiles of One. offline",
    );
    expect(asked).toEqual([]);
  });
});
