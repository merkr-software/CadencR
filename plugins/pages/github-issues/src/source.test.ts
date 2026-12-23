import { connect } from "@cadencr/tab-sdk";
import { createTestHost, jsonResponse } from "@cadencr/tab-sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TicketQuery } from "@shared/ticket";

import { GitHubSource } from "./source";

const PATH = "/api/plugin-tabs/self";
const QUERY: TicketQuery = {
  text: "",
  status: "done",
  mine: true,
  groupId: "3 https://github.com/acme/site",
};
const ISSUE = {
  number: 42,
  title: "Crash",
  url: "https://github.com/acme/app/issues/42",
  state: "closed",
  assignees: [{ login: "ada" }, { login: "bob" }],
  author: { login: "eve" },
  labels: [{ name: "bug", color: "ff0000" }],
  comments: 1,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-02T00:00:00Z",
};
const repository = (host: string, full_name: string) => ({
  host,
  full_name,
  hostname: "github.com",
  web_url: `https://github.com/${full_name}`,
});

let host: ReturnType<typeof createTestHost>;
let client: Awaited<ReturnType<typeof connect>>;
beforeEach(async () => {
  host = createTestHost({ surface: { kind: "page", instanceId: "test" } });
  client = await connect({ transport: host.transport });
});
afterEach(() => client.close());

describe("GitHubSource", () => {
  it("offers the GitHub repositories of the user's projects", async () => {
    host.route(
      "GET",
      `${PATH}/projects`,
      jsonResponse(200, [
        { id: 1, name: "App", repository: repository("GitHub", "acme/app") },
        { id: 2, name: "Fork", repository: repository("GitHub", "acme/app") },
        { id: 3, name: "Site", repository: repository("GitHub", "acme/site") },
        { id: 4, name: "Lab", repository: repository("GitLab", "acme/lab") },
        { id: 5, name: "Notes" },
      ]),
    );
    expect(await new GitHubSource().groups()).toEqual([
      { id: "1 https://github.com/acme/app", name: "acme/app (App)", projectId: 1 },
      { id: "2 https://github.com/acme/app", name: "acme/app (Fork)", projectId: 2 },
      { id: "3 https://github.com/acme/site", name: "acme/site", projectId: 3 },
    ]);
  });

  it("asks Cadencr for a page of issues", async () => {
    host.route(
      "GET",
      `${PATH}/issues`,
      jsonResponse(200, { issues: [ISSUE], next_cursor: "Y3Vyc29yOjM=", repository: "acme/site" }),
    );
    const page = await new GitHubSource().list(QUERY, "Y3Vyc29yOjI=");
    const request = host.requests.find(({ method }) => method === "api.request");
    expect(request?.params).toMatchObject({
      query: {
        project_id: "3",
        repository: "https://github.com/acme/site",
        state: "closed",
        assigned_to_me: "true",
        cursor: "Y3Vyc29yOjI=",
      },
    });
    expect(page).toMatchObject({
      next: "Y3Vyc29yOjM=",
      tickets: [{ key: "#42", status: { name: "Closed", tone: "done" }, assignee: "ada, bob" }],
    });
  });

  it.each([
    ["ISSUES_NOT_CONNECTED", 409, "not-connected"],
    ["ISSUES_AUTH_REJECTED", 409, "refused"],
    ["ISSUES_RATE_LIMITED", 429, "rate-limited"],
    ["ISSUES_NOT_FOUND", 404, "not-found"],
    ["ISSUES_REPOSITORY_CHANGED", 409, "moved"],
    ["ISSUES_UNAVAILABLE", 502, "unavailable"],
  ])("turns %s into its own state", async (code, status, kind) => {
    host.route("GET", `${PATH}/issues`, jsonResponse(status, { error: "why", code }));
    await expect(new GitHubSource().list(QUERY, null)).rejects.toMatchObject({
      kind,
      message: "why",
    });
  });
});
