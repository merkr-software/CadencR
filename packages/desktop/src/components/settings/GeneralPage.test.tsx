import { beforeEach, afterEach, describe, expect, it } from "vitest";
import userEvent from "@testing-library/user-event";
import { screen } from "@/test-utils";
import { LanguageProvider } from "@/lib/i18n/LanguageProvider";
import { GeneralPage } from "./GeneralPage";
import { useShortcutsHelpStore } from "@/stores/shortcuts-help-store";
import { renderWithQueries, unsetSettings, seedQuery } from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";
import { getGetSettingsFileQueryKey, type SettingsFileResponse } from "@/api/generated";

const render = renderWithQueries(
  unsetSettings("zoom_global", "agent_restart_resume_enabled", "ui_language"),
  (client) => {
    seedQuery<SettingsFileResponse>(client, getGetSettingsFileQueryKey(), {
      path: "settings.json",
      content: "{}",
      warnings: [],
    });
  },
);
beforeEach(rejectApiRequests);

afterEach(() => {
  useShortcutsHelpStore.setState({ open: false });
});

describe("GeneralPage", () => {
  it("opens the keyboard shortcuts modal via the store when the button is clicked", async () => {
    const user = userEvent.setup();
    render(
      <LanguageProvider>
        <GeneralPage />
      </LanguageProvider>,
    );

    expect(useShortcutsHelpStore.getState().open).toBe(false);
    await user.click(screen.getByRole("button", { name: /view shortcuts/i }));
    expect(useShortcutsHelpStore.getState().open).toBe(true);
  });
});
