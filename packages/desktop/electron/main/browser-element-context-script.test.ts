// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cancelPickerScript,
  elementContextScript,
  isHoverCurrentScript,
  nextHoverScript,
} from "./browser-element-context-script";

const run = (script: string): unknown => window.eval(script);

function pageWithButton(): HTMLElement {
  const button = document.body.appendChild(document.createElement("button"));
  Object.assign(button, {
    __reactFiber$x: {
      type: "button",
      memoizedProps: {},
      _debugStack: { stack: "at App (a.js:1:1)" },
    },
  });
  document.elementsFromPoint = () => [button];
  return button;
}

afterEach(() => {
  document.body.replaceChildren();
  document.documentElement.style.cursor = "";
  vi.useRealTimers();
});

describe("elementContextScript", () => {
  it("settles and restores the page when navigation abandons the picker", async () => {
    document.documentElement.style.cursor = "pointer";
    const selection: unknown = run(elementContextScript(null));

    expect(document.documentElement.style.cursor).toBe("crosshair");
    window.dispatchEvent(new Event("pagehide"));

    await expect(selection).resolves.toBeNull();
    expect(document.documentElement.style.cursor).toBe("pointer");
  });

  it("gives the clicked element with what its framework says of its source", async () => {
    const button = pageWithButton();
    const selection = run(elementContextScript("anchor", "one"));
    button.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    button.click();
    await expect(selection).resolves.toMatchObject({
      element: { tagName: "button" },
      probe: { framework: "react", host: { stack: "at App (a.js:1:1)" } },
    });
  });

  it("leaves nothing behind when it is cancelled", async () => {
    const button = pageWithButton();
    const clicked = vi.fn();
    button.addEventListener("click", clicked);
    const selection = run(elementContextScript(null, "one"));
    const hover = run(nextHoverScript("one"));
    run(cancelPickerScript("one"));
    await expect(selection).resolves.toBeNull();
    await expect(hover).resolves.toBeNull();
    expect(document.body.children).toHaveLength(1);
    button.click();
    expect(clicked).toHaveBeenCalledOnce();
    expect(run(nextHoverScript("one"))).toBeNull();
  });

  it("reads the hovered element only once the pointer rests, and once each", async () => {
    vi.useFakeTimers();
    const button = pageWithButton();
    void run(elementContextScript(null, "one"));
    const read = vi.fn();
    Object.defineProperty(button, "__reactFiber$x", {
      enumerable: true,
      get: () => {
        read();
        return { type: "button", memoizedProps: {}, _debugStack: { stack: "at App (a.js:1:1)" } };
      },
    });
    const hover = run(nextHoverScript("one"));
    for (let i = 0; i < 20; i++) {
      button.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    }
    expect(read).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    await expect(hover).resolves.toMatchObject({ probe: { framework: "react" } });
    expect(run(isHoverCurrentScript("one"))).toBe(true);
    const reads = read.mock.calls.length;
    const settled = vi.fn();
    void (run(nextHoverScript("one")) as Promise<unknown>).then(settled);
    button.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(500);
    expect(read).toHaveBeenCalledTimes(reads);
    expect(settled).not.toHaveBeenCalled();
    document.elementsFromPoint = () => [document.body];
    document.body.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    expect(run(isHoverCurrentScript("one"))).toBe(false);
    run(cancelPickerScript("one"));
    expect(run(isHoverCurrentScript("one"))).toBe(false);
  });
});
