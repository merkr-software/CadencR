import { expect, it, vi } from "vitest";
import { getListProjectsQueryKey, getListSchedulesQueryKey, type Schedule } from "@/api/generated";
import { renderWithQueries, seedQuery } from "@/test-fixtures/render-with-queries";
import { screen } from "@/test-utils";
import type { HomeConversation } from "./home-conversation";
import { HomeScheduleEditor, useEditSchedule } from "./HomeScheduleEditor";

vi.mock("@/components/schedules/ScheduleEditorDialog", () => ({
  ScheduleEditorDialog: ({ open, schedule }: { open: boolean; schedule: Schedule }) =>
    open ? <div role="dialog">{schedule.prompt}</div> : null,
}));

const CONVERSATION = { featureId: 1, projectId: 2, active: true } as HomeConversation;

function Line() {
  const edit = useEditSchedule();
  return (
    <button type="button" onClick={() => edit({ id: 5, prompt: "Check the build" } as Schedule)}>
      Edit
    </button>
  );
}

it("stays open when the section it was opened from goes away", async () => {
  const home = (listed: boolean) => (
    <HomeScheduleEditor conversation={CONVERSATION}>{listed && <Line />}</HomeScheduleEditor>
  );
  const { user, rerender } = renderWithQueries((client) => {
    seedQuery(client, getListProjectsQueryKey(), []);
    seedQuery(client, getListSchedulesQueryKey({ feature_id: 1, project_id: undefined }), []);
  })(home(true));
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Edit" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("Check the build");

  // Its schedule ran: the list is empty, and what is being typed must survive it.
  rerender(home(false));
  expect(screen.getByRole("dialog")).toHaveTextContent("Check the build");
});
