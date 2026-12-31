import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  seedWorkspaceSetting,
  renderWithQueries,
  startPendingQuery,
  unsetSettings,
} from "@/test-fixtures/render-with-queries";
import { getGetWorkspaceSettingQueryKey, type SettingValueResponse } from "@/api/generated";
import { act, screen, waitFor, within } from "@/test-utils";
import { server } from "@/test/msw-server";
import { HOME_HIDDEN_SETTING, HOME_ORDER_SETTING } from "@/lib/home/home-sections";
import type { HomePresence } from "./useHomePresence";
import { HomeTab } from "./HomeTab";

const mocks = vi.hoisted(() => ({
  writes: [] as { key: string; value: string }[],
  confirm: [] as (() => void)[],
  presence: {} as Partial<HomePresence>,
  navigation: { showAgent: vi.fn(), openTab: vi.fn(), openGit: vi.fn() },
}));

vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  setWorkspaceSetting: (key: string, data: { value: string }) =>
    new Promise((resolve) => {
      mocks.writes.push({ key, value: data.value });
      mocks.confirm.push(() => resolve({ value: data.value }));
    }),
}));
vi.mock("./useHomePresence", () => ({ useHomePresence: () => mocks.presence }));
vi.mock("./useHomeNavigation", () => ({ useHomeNavigation: () => mocks.navigation }));
vi.mock("./HomeStatus", () => ({
  HomeStatus: ({ actions }: { actions: React.ReactNode }) => (
    <section data-home-section="status">{actions}</section>
  ),
}));
vi.mock("./HomePorts", async () => {
  const { HomeSection } = await import("./HomeSection");
  return { HomePorts: () => <HomeSection id="ports">4810</HomeSection> };
});

const DEFAULTS = unsetSettings(HOME_ORDER_SETTING, HOME_HIDDEN_SETTING);

function renderHome(seed = DEFAULTS) {
  return renderWithQueries(seed)(
    <HomeTab
      featureId={1}
      layoutFeatureId={1}
      projectId={2}
      sessionKey="ws-feature-1"
      hasGit
      providers={undefined}
      onAskAgent={vi.fn()}
    />,
  );
}

function shownSections(): (string | undefined)[] {
  return [...document.querySelectorAll<HTMLElement>("[data-home-section]")].map(
    (section) => section.dataset.homeSection,
  );
}

async function openCustomize(user: ReturnType<typeof renderHome>["user"]): Promise<HTMLElement> {
  await user.click(screen.getByRole("button", { name: "Customize Home" }));
  return screen.findByRole("list", { name: "Sections of Home" });
}

beforeEach(() => {
  mocks.writes = [];
  mocks.confirm = [];
  mocks.presence = { status: true, tasks: true, ports: true };
});

describe("HomeTab", () => {
  it("shows the sections with something to say, and names the empty ones in one line", () => {
    mocks.presence = { ...mocks.presence, schedules: false, plugins: false, objects: undefined };
    renderHome();

    expect(shownSections()).toEqual(["status", "tasks", "ports"]);
    // One not read yet is neither shown nor called empty.
    expect(document.querySelector("[data-home-quiet]")).toHaveTextContent(
      "Nothing to show yet: Plugins, Schedules.",
    );
  });

  it("follows the stored order, without the hidden sections", () => {
    renderHome((client) => {
      seedWorkspaceSetting(HOME_ORDER_SETTING, "ports,status,tasks")(client);
      seedWorkspaceSetting(HOME_HIDDEN_SETTING, "")(client);
    });
    expect(shownSections()).toEqual(["status", "ports", "tasks"]);
  });

  it("keeps a way to customize when the status is hidden", () => {
    renderHome((client) => {
      seedWorkspaceSetting(HOME_ORDER_SETTING, null)(client);
      seedWorkspaceSetting(HOME_HIDDEN_SETTING, "status,ports")(client);
    });
    expect(shownSections()).toEqual(["tasks"]);
    expect(screen.getByRole("button", { name: "Customize Home" })).toBeInTheDocument();
  });

  it("waits for the user's choice before it draws a section", async () => {
    const reads: ((data: SettingValueResponse) => Promise<void>)[] = [];
    renderHome((client) => {
      for (const key of [HOME_ORDER_SETTING, HOME_HIDDEN_SETTING]) {
        reads.push(startPendingQuery(client, getGetWorkspaceSettingQueryKey(key)));
      }
    });
    expect(shownSections()).toEqual([]);
    expect(screen.getByRole("status")).toHaveAccessibleName("Loading…");

    await act(async () => void (await Promise.all(reads.map((answer) => answer({ value: null })))));
    expect(shownSections()).toEqual(["status", "tasks", "ports"]);
  });

  it("offers to read again a choice it could not read, rather than overwrite it", async () => {
    let failing = true;
    let answer = (): void => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    server.use(
      http.get("*/api/workspace/settings/:key", async ({ params }) => {
        if (failing) return HttpResponse.json({ error: "down" }, { status: 503 });
        await answered;
        return HttpResponse.json({ value: params.key === HOME_HIDDEN_SETTING ? "ports" : null });
      }),
    );
    const { user } = renderHome(() => {});
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your choice of sections could not be read: down",
    );
    expect(shownSections()).toEqual([]);
    expect(screen.queryByRole("button", { name: "Customize Home" })).toBeNull();

    failing = false;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("status")).toHaveAccessibleName("Loading…");
    expect(shownSections()).toEqual([]);

    answer();
    await waitFor(() => expect(shownSections()).toEqual(["status", "tasks"]));
  });

  it("leads to the conversation from the title of the tasks", async () => {
    const { user } = renderHome();
    await user.click(screen.getByRole("button", { name: /^Tasks/ }));
    expect(mocks.navigation.showAgent).toHaveBeenCalledOnce();
  });

  it("hides a section once the service has confirmed it", async () => {
    const { user } = renderHome();
    const list = await openCustomize(user);
    await user.click(within(list).getByRole("switch", { name: "Show Ports" }));
    await waitFor(() =>
      expect(mocks.writes).toEqual([{ key: HOME_HIDDEN_SETTING, value: "ports,messages" }]),
    );
    expect(shownSections()).toContain("ports");

    await act(async () => mocks.confirm[0]?.());
    await waitFor(() => expect(shownSections()).toEqual(["status", "tasks"]));
  });

  it("moves a section with the arrows, and never the status", async () => {
    const { user } = renderHome();
    const list = await openCustomize(user);
    expect(within(list).queryByRole("button", { name: "Move Status down" })).toBeNull();
    expect(within(list).getByRole("button", { name: "Move Changes up" })).toBeDisabled();

    await user.click(within(list).getByRole("button", { name: "Move Tasks up" }));
    await waitFor(() => expect(mocks.writes).toHaveLength(1));
    expect(mocks.writes[0]?.key).toBe(HOME_ORDER_SETTING);
    expect(mocks.writes[0]?.value).toMatch(/^status,changes,tasks,pull-requests,/);
  });
});
