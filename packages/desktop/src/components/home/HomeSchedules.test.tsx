import { http, HttpResponse } from "msw";
import { expect, it, vi } from "vitest";
import { server } from "@/test/msw-server";
import { render, screen, waitFor } from "@/test-utils";
import type { HomeSectionProps } from "./HomeSection";
import { HomeSchedules } from "./HomeSchedules";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigate: () => vi.fn(),
}));

it("says that the schedules could not be read, and reads them again", async () => {
  let failing = true;
  server.use(
    http.get("*/api/schedules", () =>
      failing ? HttpResponse.json({ error: "down" }, { status: 500 }) : HttpResponse.json([]),
    ),
  );
  const { user } = render(
    <HomeSchedules
      conversation={{ featureId: 1, active: true } as HomeSectionProps["conversation"]}
      navigation={{} as HomeSectionProps["navigation"]}
    />,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent("down");

  failing = false;
  await user.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});
