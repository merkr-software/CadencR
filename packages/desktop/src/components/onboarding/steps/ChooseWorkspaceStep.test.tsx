import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NewProjectOnboardingDialog } from "@/components/NewProjectOnboardingDialog";
import {
  clearDesktopBridgeOverrideForTests,
  setDesktopBridgeOverrideForTests,
} from "@/lib/desktop-bridge";
import { useImportRunStore } from "@/stores/import-run-store";
import { fakeImportApi, importable, supported } from "@/test-fixtures/import-api";
import { renderWithQueries, unsetSettings } from "@/test-fixtures/render-with-queries";
import { screen, within } from "@/test-utils";
import { server } from "@/test/msw-server";
import { ChooseWorkspaceStep } from "./ChooseWorkspaceStep";

vi.mock("@/components/settings/ProjectColorField", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/settings/ProjectColorField")>()),
  ProjectColorField: () => null,
}));
vi.mock("@/components/settings/ProjectIconField", () => ({ ProjectIconField: () => null }));

const render = renderWithQueries(unsetSettings("project_onboarding_dismissed"));
const PROJECT = { id: 7, name: "storefront", path: "/code/storefront" };

function serve(count: number) {
  const { api, handlers } = fakeImportApi({
    providers: supported("claude_code"),
    lists: { claude_code: Array.from({ length: count }, (_, i) => importable(`c${i}`)) },
    finishes: false,
  });
  server.use(
    http.post("*/api/projects", () => HttpResponse.json(PROJECT)),
    http.get("*/api/projects/7/settings", () => HttpResponse.json([])),
    http.get("*/api/git/branch", () => HttpResponse.json({ has_git: false, branch: null })),
    ...handlers,
  );
  return api;
}

describe("conversations found while a project is set up", () => {
  beforeEach(() => {
    useImportRunStore.setState({ runs: {} });
    setDesktopBridgeOverrideForTests({ pickDirectory: () => Promise.resolve(PROJECT.path) });
  });
  afterEach(clearDesktopBridgeOverrideForTests);

  it("offers them once on first run: under the folder, not in the dialog over it", async () => {
    const api = serve(2);
    const onAdvance = vi.fn();
    const { user } = render(
      <ChooseWorkspaceStep
        isPersisting={false}
        onAdvance={onAdvance}
        onBack={undefined}
        onSkipStep={vi.fn()}
      />,
    );
    expect(screen.queryByText(/conversations found/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Choose folder…" }));
    const dialog = await screen.findByRole("dialog");
    expect(await screen.findByText("2 conversations found")).toBeInTheDocument();
    expect(within(dialog).queryByText(/conversations found/)).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    await user.click(await screen.findByRole("button", { name: "Import 2 conversations" }));
    expect(await screen.findByRole("progressbar")).toBeInTheDocument();
    // The step moves on while the import runs.
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(onAdvance).toHaveBeenCalledOnce();
    api.finishes = true;
    expect(
      await screen.findByText("2 conversations imported", {}, { timeout: 3000 }),
    ).toBeInTheDocument();
  });

  it("offers them in the setup dialog of a later project", async () => {
    serve(1);
    render(
      <NewProjectOnboardingDialog projectId={7} projectName="api" open onOpenChange={vi.fn()} />,
    );
    expect(
      await within(screen.getByRole("dialog")).findByText("1 conversation found"),
    ).toBeInTheDocument();
  });
});
