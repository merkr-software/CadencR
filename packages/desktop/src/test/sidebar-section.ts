import { http, HttpResponse } from "msw";
import { API_BASE_URL, server } from "./msw-server";

// The sections supply their own conversations. The shared block also reads
// projects and live status lists for the rows.
export function mockSidebarSectionLists() {
  server.use(
    http.get(`${API_BASE_URL}/api/projects`, () => HttpResponse.json([])),
    http.get(`${API_BASE_URL}/api/features/activity`, () => HttpResponse.json([])),
    http.get(`${API_BASE_URL}/api/features/ports`, () => HttpResponse.json([])),
    http.get(`${API_BASE_URL}/api/git/feature-worktrees`, () => HttpResponse.json([])),
  );
}
