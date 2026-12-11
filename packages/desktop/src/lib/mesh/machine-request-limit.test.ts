import { describe, expect, it } from "vitest";
import { limitMachineRequest } from "./machine-request-limit";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("limitMachineRequest", () => {
  it("runs at most four reads at once per machine, and the rest in turn", async () => {
    let running = 0;
    let peak = 0;
    const gates = Array.from({ length: 6 }, () => deferred());
    const reads = gates.map((gate, index) =>
      limitMachineRequest("box", async () => {
        running += 1;
        peak = Math.max(peak, running);
        await gate.promise;
        running -= 1;
        return index;
      }),
    );
    // Another machine is not held by this one's queue.
    await expect(limitMachineRequest("other", async () => "free")).resolves.toBe("free");
    await Promise.resolve();
    expect(running).toBe(4);
    for (const gate of gates) gate.resolve();
    await expect(Promise.all(reads)).resolves.toEqual([0, 1, 2, 3, 4, 5]);
    expect(peak).toBe(4);
  });

  it("frees the slot of a read that failed", async () => {
    await expect(
      limitMachineRequest("box", async () => {
        throw new Error("refused");
      }),
    ).rejects.toThrow("refused");
    await expect(limitMachineRequest("box", async () => "next")).resolves.toBe("next");
  });
});
