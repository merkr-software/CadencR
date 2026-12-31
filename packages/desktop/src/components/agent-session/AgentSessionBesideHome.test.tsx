import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getListSchedulesQueryKey, type Schedule } from "@/api/generated";
import type { HomeSectionId } from "@/lib/home/home-sections";
import { PROVIDER_IDS } from "@/lib/providers";
import { parseThinkingEffort } from "@/shared/thinking-effort";
import {
  emptyWorkspaceSettings,
  noDrafts,
  noSessionSchedules,
  noUsageStats,
  noVirtualSkills,
  renderWithQueries,
  seedQuery,
} from "@/test-fixtures/render-with-queries";
import { server } from "@/test/msw-server";
import { screen } from "@/test-utils";
import { AgentSession } from "./AgentSession";

const home = vi.hoisted(() => ({ shown: new Set<string>() }));
vi.mock("@/components/home/home-beside", () => ({ useHomeBeside: () => home.shown }));
const SCHEDULE = {
  id: 3,
  prompt: "Check the build",
  enabled: true,
  completed: false,
  next_run_at: "2027-01-01T09:00:00Z",
  recurrence: { kind: "once" },
  target: { kind: "conversation", feature_id: 1 },
} as unknown as Schedule;

const render = renderWithQueries(
  emptyWorkspaceSettings,
  noSessionSchedules,
  noVirtualSkills,
  noUsageStats,
  noDrafts,
  (client) => {
    seedQuery(client, getListSchedulesQueryKey({ feature_id: 1 }), [SCHEDULE]);
  },
);

/** What the composer says that Home can say too, by the section that says it there. */
const DUPLICATES = {
  status: () => screen.queryByRole("button", { name: /^Context usage 25%/ }),
  tasks: () => screen.queryByRole("button", { name: "Tasks: 1 of 2 done" }),
  schedules: () => screen.queryByRole("region", { name: "Scheduled messages" }),
} satisfies Partial<Record<HomeSectionId, () => HTMLElement | null>>;

function show(...shown: HomeSectionId[]) {
  home.shown = new Set(shown);
  return render(
    <AgentSession
      agentType="session"
      featureId={1}
      projectId={2}
      blocks={[{ id: "1", type: "text", content: "Done" }]}
      status="idle"
      selection={{ providerId: PROVIDER_IDS.CLAUDE_CODE, modelId: "opus" }}
      onModelChange={vi.fn()}
      currentThinkingEffort={parseThinkingEffort("high")}
      onThinkingEffortChange={vi.fn()}
      contextUsage={{
        inputTokens: 50_000,
        outputTokens: 0,
        contextWindow: 200_000,
        wasCompacted: false,
      }}
      todos={[
        { content: "Read", status: "completed", activeForm: "Reading" },
        { content: "Write", status: "pending", activeForm: "Writing" },
      ]}
      onSend={vi.fn()}
      onStop={vi.fn()}
    />,
  );
}

// What the composer reads besides, none of which matters here.
beforeEach(() => server.use(http.get("*/api/*", () => HttpResponse.json(null))));

describe("the composer beside Home", () => {
  it("says everything itself without Home on screen", () => {
    show();
    for (const [section, find] of Object.entries(DUPLICATES)) {
      expect(find(), section).toBeInTheDocument();
    }
  });

  it.each(Object.keys(DUPLICATES) as (keyof typeof DUPLICATES)[])(
    "leaves out what Home's %s says, and nothing else",
    (section) => {
      show(section);
      for (const [other, find] of Object.entries(DUPLICATES)) {
        if (other === section) expect(find(), other).toBeNull();
        else expect(find(), other).toBeInTheDocument();
      }
      // What the user sets from the composer stays named there, whatever Home says.
      expect(screen.getByRole("button", { name: /opus/i })).toBeInTheDocument();
    },
  );
});
