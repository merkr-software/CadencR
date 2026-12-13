// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { redactDiagnosticMessage, streamDiagnosticDetail } from "./renderer-diagnostic-stream";
import { captureDiagnosticContext } from "./renderer-diagnostics";
import { exportBrowserDiagnostics } from "./renderer-diagnostics-browser";
import { parseEnvelope } from "./ws-envelope";
import { diagnosticContextSchema } from "@/shared/renderer-diagnostics";

afterEach(() => {
  vi.restoreAllMocks();
});

const envelope = (action: string, payload: unknown, domain = "session") => ({
  id: "1",
  domain,
  action,
  payload,
});

describe("stream error breadcrumbs", () => {
  it("records a bounded code and a redacted message on error frames", () => {
    expect(
      streamDiagnosticDetail(
        envelope("error", {
          code: "SDK_ERROR",
          message: "Could not read /Users/alice/.claude/settings.json",
        }),
      ),
    ).toEqual({
      domain: "session",
      action: "error",
      code: "SDK_ERROR",
      message: "Could not read <path>",
    });
    expect(
      streamDiagnosticDetail(envelope("worktree.setup_error", { error: "git exited with 128" })),
    ).toEqual({
      domain: "session",
      action: "worktree.setup_error",
      message: "git exited with 128",
    });
    expect(streamDiagnosticDetail(envelope("error", { code: "x".repeat(500) })).code).toBe("other");
    expect(streamDiagnosticDetail(envelope("error", { code: "lower case" })).code).toBe("other");
    expect(streamDiagnosticDetail(envelope("error", { code: 42, message: {} }))).toEqual({
      domain: "session",
      action: "error",
    });
    expect(streamDiagnosticDetail(envelope("error", "plain"))).toEqual({
      domain: "session",
      action: "error",
    });
  });

  it("never reads payloads of ordinary frames", () => {
    expect(
      streamDiagnosticDetail(envelope("message", { message: "private completion", code: "X" })),
    ).toEqual({ domain: "session", action: "message" });
  });

  it.each([
    ["Bearer abcdef.ghijkl failed", "Bearer <secret> failed"],
    ['password: "hunter two" is wrong', "password: <secret> is wrong"],
    ["DB_PASSWORD = hunter rejected", "DB_PASSWORD= <secret> rejected"],
    ["client_secret: hunter", "client_secret: <secret>"],
    ["GITHUB_TOKEN=gho_short denied", "<redacted> denied"],
    ["api_key=sk-live-1234567890 rejected", "<redacted> rejected"],
    ["invalid key sk-ant-api03-AbCdEf123456", "invalid key <redacted>"],
    ["AWS AKIAIOSFODNN7EXAMPLE refused", "AWS <redacted> refused"],
    ["auth Basic dXNlcjpwYXNz", "auth Basic <secret>"],
    ["jwt eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl expired", "jwt <redacted> expired"],
    ["session a48cc11a-8a72-47f7-8577-d5c533d7909c lost", "session <redacted> lost"],
    ["model claude-sonnet-4-5-20250929 not found", "model <redacted> not found"],
    ["fetch https://user:pw@host.example/v1?key=1 failed", "fetch <url> failed"],
    ["mail alice@example.com bounced", "mail <email> bounced"],
    ["cannot open ~/Projects/acme/src/main.rs:12", "cannot open <path>"],
    ["spawn C:\\Users\\alice\\bin\\claude.exe ENOENT", "spawn <path> ENOENT"],
    ["see packages/service/src/lib.rs", "see <path>"],
    ["checkout feature/fix-login-for-bigclient failed", "checkout <path> failed"],
    ["clone acme-corp/secret-project failed", "clone <path> failed"],
    ["read /Users/alice,/Users/bob", "read <path>"],
    ["Could not read settings.json", "Could not read <file>"],
    [
      'invalid type: string "please refactor my billing module", expected u64',
      "invalid type: string <value>, expected <redacted>",
    ],
    [
      "unknown variant `fix the login bug`, expected one of",
      "unknown variant <value>, expected one of",
    ],
    ["bad value 'my private note' here", "bad value <value> here"],
    ['bad value "please refactor my', "bad value <value>"],
    ["copy a/b/c d/e/f g/h/i", "copy <path>"],
    ["line one\n\tline\u0000two", "line one line two"],
    ["Rate limit reached, retry in 5 s (v0.16.4)", "Rate limit reached, retry in 5 s (v0.16.4)"],
    ["max tokens: 4096", "max tokens: 4096"],
    ["connect to 192.168.1.20 failed", "connect to <redacted> failed"],
    ["session 123456789012 not found", "session <redacted> not found"],
    ["card 4111,1111,1111,1111", "card <redacted>"],
    ["unknown field ‘fix the login bug’ here", "unknown field <value> here"],
    ["bad «my private note» and „another one“ or 「秘密」", "bad <value> and <value> or <value>"],
    ["unknown variant 'can't stop the billing' here", "unknown variant <value>"],
    ["password: ( hunter )", "password: ( <secret> )"],
    ["password: - hunter", "password: - <secret>"],
    ["passphrase: hunter", "passphrase: <secret>"],
    ["fatal: a branch named fixlogin already exists", "fatal: a branch <value> already exists"],
    ["getaddrinfo ENOTFOUND myhost", "getaddrinfo ENOTFOUND <value>"],
    ["commit deadbeef missing", "commit <redacted> missing"],
    [
      'API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}',
      "API Error: 529 {<redacted> type: overloaded_error }}",
    ],
    ['quoted "acme_secret_error" here', "quoted <value> here"],
    ["connect ECONNREFUSED ::1:5005", "connect ECONNREFUSED <redacted>"],
    ['{"prompt":"refactor billing","retry":12345678}', "{<redacted>}"],
    ['invalid value "acme": expected u64', "invalid value <value>: expected <redacted>"],
    ["open /home/bob/[acme]/x failed", "open <path> failed"],
    ["GET https://h.example/q?ids=1,acme,bigclient failed", "GET <url> failed"],
    ["Branch acme failed", "Branch <value> failed"],
    ["User alice not found", "User <value> not found"],
    ["x".repeat(2_500), "<redacted>"],
    [
      "a basic error occurred, don't retry the agents' tasks",
      "a basic error occurred, don't retry the agents' tasks",
    ],
    [
      "SESSION_NOT_FOUND: WebSocket closed (read-only)",
      "SESSION_NOT_FOUND: WebSocket closed (read-only)",
    ],
  ])("redacts %j", (input, expected) => {
    expect(redactDiagnosticMessage(input)).toBe(expected);
  });

  it("truncates long messages and drops a word cut by the scan limit", () => {
    const long = redactDiagnosticMessage("word ".repeat(100));
    expect(long.length).toBeLessThanOrEqual(120);
    expect(long).toMatch(/^(word )+word…$/);
    // The cut falls between tokens, never inside a placeholder.
    const placeholders = redactDiagnosticMessage("x1 word ".repeat(40));
    expect(placeholders).toMatch(/^(<redacted> word )*(<redacted> )?(<redacted>|word)…$/);
    // The limit (2000) falls inside the last word: its head alone would pass the allowlist.
    const url = `https://h/${"a".repeat(1979)}`;
    expect(redactDiagnosticMessage(`see ${url} abcdefghij${"1".repeat(20)}`)).toBe("see <url>");
  });

  it.each([
    "a".repeat(5_000),
    "a.".repeat(2_500),
    "a-".repeat(2_500),
    `"${"'".repeat(4_000)}`,
    "“".repeat(4_000),
    `a@${".".repeat(4_000)}@`,
    "[ ".repeat(2_000),
  ])("stays linear on adversarial input %#", (input) => {
    const started = performance.now();
    // Quadratic matching took ~6 ms per call on these 2,000-character inputs.
    for (let i = 0; i < 50; i++) redactDiagnosticMessage(input);
    expect(performance.now() - started).toBeLessThan(150);
  });

  it("carries the error into the captured context and the browser export", async () => {
    parseEnvelope(
      JSON.stringify(
        envelope("error", {
          code: "PROFILE_CONFIG_ERROR",
          message: "Invalid token=abc123 in /home/bob/.config/cadencr/profile.toml",
        }),
      ),
    );
    const context = captureDiagnosticContext();
    expect(diagnosticContextSchema.safeParse(context).success).toBe(true);
    const crumb = context.breadcrumbs.findLast((event) => event.detail.action === "error");
    expect(crumb?.detail).toEqual({
      domain: "session",
      action: "error",
      code: "PROFILE_CONFIG_ERROR",
      message: "Invalid <redacted> in <path>",
    });

    const blobs: Blob[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      blobs.push(blob as Blob);
      return "blob:test";
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    await exportBrowserDiagnostics(context);
    const exported = await blobs[0].text();
    expect(exported).toContain("PROFILE_CONFIG_ERROR");
    expect(exported).not.toMatch(/abc123|\/home\/bob|profile\.toml/);
  });
});
