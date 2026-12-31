import { http, HttpResponse } from "msw";
import { expect, it, vi } from "vitest";
import { renderWithQueries, seedWorkspaceSetting } from "@/test-fixtures/render-with-queries";
import { act, screen, waitFor, within } from "@/test-utils";
import { server } from "@/test/msw-server";
import {
  HOME_HIDDEN_SETTING,
  HOME_ORDER_SETTING,
  HOME_SECTION_IDS,
  type HomeSectionId,
} from "@/lib/home/home-sections";
import { HomeTab } from "./HomeTab";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigate: () => vi.fn(),
}));
vi.mock("./useHomeNavigation", () => ({ useHomeNavigation: () => ({}) }));
vi.mock("./useBoardSize", () => ({
  useBoardSize: () => [{ visible: true, columns: 1 }, () => {}],
}));

const READS = {
  agents: { path: "*/api/features/1/subagents", none: [] },
  objects: { path: "*/api/features/1/objects", none: { objects: [], answers: [] } },
  resources: { path: "*/api/features/resources", none: [] },
  schedules: { path: "*/api/schedules", none: [] },
} satisfies Partial<Record<HomeSectionId, { path: string; none: object }>>;
type ReadId = keyof typeof READS;

const section = (id: ReadId) =>
  document.querySelector<HTMLElement>(`[data-home-section="${id}"]`) ?? undefined;

function renderOnly(id: ReadId) {
  const hidden = HOME_SECTION_IDS.filter((other) => other !== id).join(",");
  return renderWithQueries((client) => {
    seedWorkspaceSetting(HOME_ORDER_SETTING, null)(client);
    seedWorkspaceSetting(HOME_HIDDEN_SETTING, hidden)(client);
  })(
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

it.each(Object.keys(READS) as ReadId[])(
  "keeps the %s that could not be read on screen, and does not ask again and again",
  async (id) => {
    let reads = 0;
    let recovery: Promise<void> | null = null;
    server.use(
      http.get(READS[id].path, async () => {
        reads += 1;
        if (!recovery) return HttpResponse.json({ error: "down" }, { status: 500 });
        await recovery;
        return HttpResponse.json(READS[id].none);
      }),
    );
    const { user } = renderOnly(id);
    await waitFor(() => expect(reads).toBeGreaterThan(1));
    // Showing the section reads once more, and that is all.
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
    expect(reads).toBe(2);
    expect(section(id)).toHaveTextContent("down");
    // Nothing was read: "0" would be a claim.
    expect(section(id)).not.toHaveTextContent("0");

    const { promise, resolve: recover } = Promise.withResolvers<void>();
    recovery = promise;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(reads).toBe(3));
    expect(within(section(id)!).queryByRole("alert")).toBeNull();
    expect(within(section(id)!).getByRole("status")).toHaveAccessibleName("Loading…");

    recover();
    await waitFor(() => expect(section(id)).toBeUndefined());
    expect(document.querySelector("[data-home-quiet]")).toBeInTheDocument();
  },
);
