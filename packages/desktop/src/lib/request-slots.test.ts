import { describe, expect, it } from "vitest";
import { requestSlots } from "./request-slots";

function deferred() {
  let resolve: (value: string) => void = () => {};
  const promise = new Promise<string>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("requestSlots", () => {
  it("runs at most `limit` requests at once, the next one in line taking a freed slot", async () => {
    const withSlot = requestSlots(2);
    const requests = [deferred(), deferred(), deferred()];
    const started: number[] = [];
    const results = requests.map((request, index) =>
      withSlot(undefined, () => {
        started.push(index);
        return request.promise;
      }),
    );
    await settle();
    expect(started).toEqual([0, 1]);
    requests[1]?.resolve("second");
    await expect(results[1]).resolves.toBe("second");
    await settle();
    expect(started).toEqual([0, 1, 2]);
    requests[0]?.resolve("first");
    requests[2]?.resolve("third");
    await expect(Promise.all(results)).resolves.toEqual(["first", "second", "third"]);
  });

  it("drops a request aborted while it waits, without it ever taking a slot", async () => {
    const withSlot = requestSlots(1);
    const first = deferred();
    const started: string[] = [];
    const running = withSlot(undefined, () => {
      started.push("first");
      return first.promise;
    });
    const controller = new AbortController();
    const aborted = withSlot(controller.signal, () => {
      started.push("aborted");
      return Promise.resolve("never");
    });
    const next = withSlot(undefined, () => {
      started.push("next");
      return Promise.resolve("next");
    });
    controller.abort(new Error("left the page"));
    await expect(aborted).rejects.toThrow("left the page");
    first.resolve("first");
    await expect(running).resolves.toBe("first");
    await expect(next).resolves.toBe("next");
    expect(started).toEqual(["first", "next"]);
  });

  it("refuses a request already aborted and frees a slot when one fails", async () => {
    const withSlot = requestSlots(1);
    const controller = new AbortController();
    controller.abort(new Error("gone"));
    await expect(withSlot(controller.signal, () => Promise.resolve("x"))).rejects.toThrow("gone");
    await expect(withSlot(undefined, () => Promise.reject(new Error("502")))).rejects.toThrow(
      "502",
    );
    await expect(withSlot(undefined, () => Promise.resolve("after"))).resolves.toBe("after");
  });
});
