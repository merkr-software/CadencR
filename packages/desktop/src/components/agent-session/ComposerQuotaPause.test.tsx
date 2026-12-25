import { expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@/test/msw-server";
import { render, screen, waitFor } from "@/test-utils";
import { ComposerQuotaPause } from "./ComposerQuotaPause";

it("says the offer could not be read until a retry answers", async () => {
  let answer: () => void = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  let reads = 0;
  server.use(
    http.get("*/api/features/7/quota-pause", async () => {
      reads += 1;
      if (reads === 1) return HttpResponse.json({ error: "down" }, { status: 503 });
      await answered;
      return HttpResponse.json({ feature_id: 7, provider: "claude", resets_at: 4_000_000_000 });
    }),
  );
  const { user } = render(<ComposerQuotaPause featureId={7} isAgentWorking={false} />);
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(screen.getByRole("alert")).toHaveTextContent(/usage limit stopped this conversation/);
  await user.click(retry);
  await waitFor(() => expect(reads).toBe(2));
  expect(screen.getByRole("button", { name: "Retry" })).toBeDisabled();
  answer();
  expect(await screen.findByRole("button", { name: "Not now" })).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
