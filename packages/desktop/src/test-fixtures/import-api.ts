import { http, HttpResponse } from "msw";
import type {
  ImportConversationSummary,
  ImportJobState,
  ImportLocation,
  ImportProviderStatus,
  SkipReason,
  StartImportRequest,
} from "@/api/generated";
import { API_BASE_URL } from "@/test/msw-server";

const PROJECT_FOLDER: ImportLocation = {
  kind: "project",
  path: "/code/storefront",
  branch: null,
};
export const CHECKOUT_WORKTREE: ImportLocation = {
  kind: "worktree",
  path: "/worktrees/checkout",
  branch: "feature/checkout",
};

export function importable(
  id: string,
  overrides: Partial<ImportConversationSummary> = {},
): ImportConversationSummary {
  return {
    source_session_id: id,
    title: `Conversation ${id}`,
    message_count: 3,
    modified_at: "2026-12-20T10:00:00Z",
    already_imported: false,
    location: PROJECT_FOLDER,
    ...overrides,
  };
}

interface FakeImportApi {
  providers: ImportProviderStatus[];
  /** One provider's list, an error message, or a promise of either. */
  lists: Record<
    string,
    ImportConversationSummary[] | string | Promise<ImportConversationSummary[]>
  >;
  /** Why a session is left out by the jobs. */
  skips: Record<string, SkipReason>;
  /** Refuses to start a provider's job, with this message. */
  refusals: Record<string, string>;
  /** Keeps the jobs running until set to true. */
  finishes: boolean;
  started: { provider: string; sessionIds: string[] }[];
}

const CATALOG_LABELS: Record<string, string> = {
  claude_code: "Claude",
  codex_cli: "Codex",
  cursor: "Cursor",
  antigravity: "Antigravity",
};

/** The import routes of the service over plain data a test sets and changes. */
export function fakeImportApi(overrides: Partial<FakeImportApi> = {}) {
  const api: FakeImportApi = {
    providers: [],
    lists: {},
    skips: {},
    refusals: {},
    finishes: true,
    started: [],
    ...overrides,
  };
  const failure = (error: string) => HttpResponse.json({ error }, { status: 500 });
  const url = (path: string) => `${API_BASE_URL}/api/${path}`;

  function job(id: string): ImportJobState {
    const { sessionIds } = api.started[Number(id)];
    const done = api.finishes ? sessionIds : [];
    return {
      job_id: id,
      status: api.finishes ? "done" : "running",
      total: sessionIds.length,
      completed: done.length,
      imported: done
        .filter((session) => !api.skips[session])
        .map((session, index) => ({ source_session_id: session, feature_id: 100 + index })),
      skipped: done
        .filter((session) => api.skips[session])
        .map((session) => ({ source_session_id: session, reason: api.skips[session] })),
    };
  }

  const handlers = [
    http.get(url("agent-catalog"), () =>
      HttpResponse.json({
        providers: Object.entries(CATALOG_LABELS).map(([id, label]) => ({ id, label, models: [] })),
      }),
    ),
    http.get(url("imports/providers"), () => HttpResponse.json({ providers: api.providers })),
    http.get(url("projects/:id/imports/:provider/conversations"), async ({ params }) => {
      const list = await api.lists[String(params.provider)];
      return typeof list === "string"
        ? failure(list)
        : HttpResponse.json({ conversations: list ?? [] });
    }),
    http.post<{ provider: string }, StartImportRequest>(
      url("projects/:id/imports/:provider"),
      async ({ params: { provider }, request }) => {
        const { session_ids: sessionIds } = await request.json();
        const refusal = api.refusals[provider];
        if (refusal) return failure(refusal);
        api.started.push({ provider, sessionIds });
        return HttpResponse.json({ job_id: String(api.started.length - 1) });
      },
    ),
    http.get(url("imports/jobs/:job"), ({ params }) => HttpResponse.json(job(String(params.job)))),
  ];
  return { api, handlers };
}

export function supported(...providers: string[]): ImportProviderStatus[] {
  return providers.map((provider) => ({ provider, support: "supported", message: null }));
}
