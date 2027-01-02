import { EventEmitter } from "node:events";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WebContents } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SourceSession } from "./source-session";

vi.mock("../runtime-config", () => ({
  getRuntimeConfig: () => ({ baseUrl: "http://service.test", authToken: "token" }),
}));

const request = vi.fn(async (url: string, _init?: RequestInit): Promise<Response> => {
  const { pathname } = new URL(url);
  return Response.json(pathname.endsWith("/working-dir") ? { path: root } : { project_id: 3 });
});
const client = Object.assign(new EventEmitter(), {
  isAttached: () => true,
  sendCommand: vi.fn(async () => ({})),
});
const contents = { debugger: client, isDestroyed: () => false } as unknown as WebContents;
const probe = {
  framework: "react",
  host: {
    name: "h1",
    source: null,
    stack: null,
    render: "last",
    index: 0,
    props: { complete: true, list: [] },
  },
  owners: [],
  outer: false,
};
let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "source-session-")));
  vi.stubGlobal("fetch", request);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  request.mockClear();
  client.sendCommand.mockClear();
});
afterEach(() => {
  rmSync(root, { recursive: true });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("SourceSession", () => {
  it("asks for nothing on a page without a known framework, or with a forged answer", async () => {
    const session = new SourceSession(contents, 8);
    expect(await session.resolve(null)).toBeNull();
    expect(await session.resolve({ framework: "react", host: "/etc/passwd" })).toBeNull();
    await session.close();
    expect(request).not.toHaveBeenCalled();
    expect(client.sendCommand).not.toHaveBeenCalled();
  });

  it("looks up the folder of the conversation once, and lets go of the debugger", async () => {
    const session = new SourceSession(contents, 8);
    await session.resolve(probe);
    await session.resolve(probe);
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      "http://service.test/api/features/8",
      "http://service.test/api/features/8/working-dir?project_id=3",
    ]);
    await session.close();
    expect(client.sendCommand).toHaveBeenLastCalledWith("Debugger.disable");
  });

  it("leaves the debugger off when it ends before the folder is known", async () => {
    let answer: (response: Response) => void = () => undefined;
    request.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const session = new SourceSession(contents, 8);
    const found = session.resolve(probe);
    await session.close();
    answer(Response.json({ project_id: 3 }));
    expect(await found).toBeNull();
    expect(await session.resolve(probe)).toBeNull();
    expect(client.sendCommand).not.toHaveBeenCalled();
  });

  it("finds nothing in a tab of no conversation", async () => {
    expect(await new SourceSession(contents, null).resolve(probe)).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it("finds nothing, without an error, when the service does not answer", async () => {
    request.mockResolvedValueOnce(new Response(null, { status: 500 }));
    expect(await new SourceSession(contents, 8).resolve(probe)).toBeNull();
    expect(client.sendCommand).not.toHaveBeenCalled();
  });
});
