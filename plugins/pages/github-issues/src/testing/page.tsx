import { QueryClientProvider } from "@tanstack/react-query";
import { CadencrProvider } from "@cadencr/tab-sdk/react";
import { createTestHost, jsonResponse, type TestHost } from "@cadencr/tab-sdk/testing";
import { act, cleanup, render } from "@testing-library/react";
import { vi } from "vitest";

import { App } from "@/App";
import type { PageShortcut } from "@/lib/shortcuts";
import { newQueryClient } from "@/lib/query-client";
import { shortcuts } from "../../tab.json";
import { discussion, file, issue, mergeStatus, pull, REPOSITORY } from "./fixtures";

const SELF = "/api/plugin-tabs/self";
type Method = "GET" | "POST" | "PUT" | "DELETE";

export interface Sent {
  method: string;
  path: string;
  query: Record<string, string> | undefined;
  body: unknown;
}

export interface Page {
  host: TestHost;
  /** What the service answers to `path`, under the plugin's own routes. */
  answer: (method: Method, path: string, body: unknown, status?: number) => void;
  /** Every request that writes, in order. */
  writes: () => Sent[];
  toasts: () => unknown[];
  /** The keys of `tab.json`. */
  press: (shortcut: PageShortcut) => void;
  open: () => void;
}

/** The page over a repository with pull request 12 and issue 7. */
export function createPage(): Page {
  const host = createTestHost({
    surface: { kind: "page", instanceId: "test" },
    shortcuts: shortcuts.map(({ id }) => id),
  });
  const answer: Page["answer"] = (method, path, body, status = 200) =>
    host.route(method, `${SELF}${path}`, jsonResponse(status, body));
  const repository = {
    host: "GitHub",
    hostname: "github.com",
    full_name: "acme/shop",
    web_url: REPOSITORY,
  };
  answer("GET", "/projects", [{ id: 1, name: "shop", repository }]);
  answer("GET", "/conversations", []);
  answer("GET", "/pulls", { repository: REPOSITORY, viewer: "me", pulls: [pull()] });
  answer("GET", "/pulls/12", pull());
  answer("GET", "/pulls/12/discussion", discussion());
  answer("GET", "/pulls/12/files", { files: [file] });
  answer("GET", "/pulls/12/findings", []);
  answer("GET", "/pulls/12/merge", mergeStatus());
  answer("GET", "/issues", { repository: REPOSITORY, issues: [issue()] });
  answer("GET", "/issues/7", issue());
  answer("GET", "/issues/7/comments", { comments: [], truncated: false });
  return {
    host,
    answer,
    writes: () =>
      host.requests.flatMap(({ method, params }) => {
        if (method !== "api.request") return [];
        const { path, query, body, ...request } = params as {
          method: string;
          path: string;
          query?: Record<string, string>;
          body?: string;
        };
        if (request.method === "GET") return [];
        return [
          {
            method: request.method,
            path: path.replace(SELF, ""),
            query,
            body: body ? (JSON.parse(body) as unknown) : null,
          },
        ];
      }),
    toasts: () =>
      host.requests.filter(({ method }) => method === "ui.toast").map(({ params }) => params),
    press: (shortcut) => act(() => host.pressShortcut(shortcut)),
    open: () => {
      render(
        <CadencrProvider connectOptions={{ transport: host.transport }} fallback={null}>
          <QueryClientProvider client={newQueryClient()}>
            <App />
          </QueryClientProvider>
        </CadencrProvider>,
      );
    },
  };
}

/** happy-dom lays nothing out: every element is near the screen. */
export function showEverything(): void {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly seen: (entries: { isIntersecting: boolean }[]) => void) {}
      observe(): void {
        this.seen([{ isIntersecting: true }]);
      }
      disconnect(): void {}
    },
  );
}

export function closePage(): void {
  cleanup();
  vi.unstubAllGlobals();
}
