import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as notify from "@/lib/notify-agent-done";
import { announcePrAutopilot } from "@/lib/pr-autopilot-notice";
import { queryClient } from "@/lib/queryClient";
import { toast } from "@/lib/toast";
import { server } from "@/test/msw-server";

const EVENT = { feature_id: 1, pr_number: 42 };

beforeEach(() => {
  vi.restoreAllMocks();
  queryClient.clear();
});

describe("announcePrAutopilot", () => {
  it("notifies the news the service gives, and nothing for a plain change", async () => {
    server.use(
      http.get("*/api/features/1", () =>
        HttpResponse.json({ id: 1, title: "Retry cards", project_id: 7 }),
      ),
    );
    vi.spyOn(notify, "isWatchingFeature").mockReturnValue(false);
    const sent = vi.spyOn(notify, "notifyAgentDone").mockReturnValue();
    await announcePrAutopilot(EVENT);
    expect(sent).not.toHaveBeenCalled();

    await announcePrAutopilot({ ...EVENT, notice: "ready" });
    expect(sent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        status: "completed",
        featureTitle: "Retry cards",
        projectId: 7,
        body: "#42 is ready to merge",
      }),
    );
    await announcePrAutopilot({ ...EVENT, notice: "handed_over" });
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ status: "needs_input" }));
  });

  it("tells it in the app to the user who watches the conversation", async () => {
    vi.spyOn(notify, "isWatchingFeature").mockReturnValue(true);
    const shown = vi.spyOn(toast, "success").mockReturnValue("t");
    await announcePrAutopilot({ ...EVENT, notice: "ready" });
    expect(shown).toHaveBeenCalledExactlyOnceWith("#42 is ready to merge");
  });
});
