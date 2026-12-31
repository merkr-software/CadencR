import { act, render, screen } from "@/test-utils";
import { beforeEach, expect, it, vi } from "vitest";

import { Toaster } from "@/components/toaster/Toaster";
import { toast } from "@/lib/toast";
import { handleAppEnvelope } from "@/stores/session-status-handlers";

const openSettingsSection = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("@/lib/settings-navigation", () => ({ openSettingsSection }));

beforeEach(() => toast.dismiss());

function connect(payload: Record<string, unknown>): void {
  act(() => void handleAppEnvelope("app", "remote_connected", payload));
}

it("keeps one toast per device, however often it comes back", async () => {
  const { user } = render(<Toaster />);
  for (let i = 0; i < 10; i++) connect({ device_id: 1, label: "iPhone" });
  connect({ device_id: 2, label: "iPad" });

  expect(screen.getAllByText("iPhone connected")).toHaveLength(1);
  expect(screen.getAllByText("iPad connected")).toHaveLength(1);

  await user.click(screen.getAllByRole("button", { name: "View devices" })[0]!);
  expect(openSettingsSection).toHaveBeenCalledOnce();
});

it("still announces a device it cannot name", () => {
  render(<Toaster />);
  connect({ device_id: 3, label: null });
  connect({ unexpected: true });
  expect(screen.getAllByText("A device connected")).toHaveLength(2);
});
