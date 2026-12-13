import { expect, it, onTestFinished } from "vitest";

it("honors handlers loaded during a Node test and resets them at teardown", async () => {
  const savedFetch = globalThis.fetch;
  const { server } = await import("./msw-server");
  const { http, HttpResponse } = await import("msw");
  const original = server.listHandlers();
  const url = "https://late-handler.invalid/api/explicit";
  server.use(http.get(url, () => HttpResponse.json({ count: 7 }, { status: 201 })));
  for (const send of [savedFetch, globalThis.fetch]) {
    const response = await send(url);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ count: 7 });
  }
  expect(await (await fetch("data:text/plain,icon")).text()).toBe("icon");
  onTestFinished(() => {
    expect(server.listHandlers()).toEqual(original);
  });
});
