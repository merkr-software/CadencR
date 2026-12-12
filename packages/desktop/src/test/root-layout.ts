import { http, HttpResponse } from "msw";
import { vi } from "vitest";
import { installSessionIntegration } from "@/lib/session-integration";
import { useSessionStatusStore } from "@/stores/session-status-store";
import { API_BASE_URL, server } from "./msw-server";

const settings = [
  "notification_mode",
  "notch_display_mode",
  "notch_primary_style",
  "notch_always_on",
  "notch_always_animate",
  "editor_backend",
  "zoom_global",
];

// These layout tests mount the route without main.tsx or a live session socket.
export function setupRootLayout() {
  server.use(
    http.get(`${API_BASE_URL}/api/archive-cleanups`, () => HttpResponse.json([])),
    http.get(`${API_BASE_URL}/api/themes`, () => HttpResponse.json([])),
    http.get(`${API_BASE_URL}/api/themes/managed`, () => HttpResponse.json([])),
    http.get(`${API_BASE_URL}/api/git/pr-statuses`, () => HttpResponse.json([])),
    ...settings.map((key) =>
      http.get(`${API_BASE_URL}/api/workspace/settings/${key}`, () =>
        HttpResponse.json({ value: null }),
      ),
    ),
  );
  const dispose = installSessionIntegration();
  const connect = vi
    .spyOn(useSessionStatusStore.getState(), "connect")
    .mockImplementation(() => {});
  // Vitest runs this disposer after the shared DOM cleanup.
  return () => {
    connect.mockRestore();
    dispose();
  };
}
