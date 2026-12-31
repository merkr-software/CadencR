import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePillRoom } from "./usePillRoom";

const STRIP = new DOMRect(12, 3, 366, 38);
/** What is on the page, topmost first; a box over all of them is the pill itself. */
let page: HTMLElement[] = [];
const strip = document.createElement("div");
strip.getBoundingClientRect = () => STRIP;

function put(tag: string, left: number, top: number, right: number, bottom: number): void {
  const element = document.createElement(tag);
  element.getBoundingClientRect = () => new DOMRect(left, top, right - left, bottom - top);
  page.push(element);
}

beforeEach(() => {
  page = [strip];
  vi.useFakeTimers();
  document.elementsFromPoint = (x, y) =>
    page.filter((element) => {
      const box = element.getBoundingClientRect();
      return x >= box.left && x < box.right && y >= box.top && y < box.bottom;
    });
});
afterEach(() => vi.useRealTimers());

const room = () => renderHook(() => usePillRoom({ current: strip }, true)).result;
const at = (left: number, right: number, down = 0) => ({
  paddingLeft: left - STRIP.left,
  paddingRight: STRIP.right - right,
  gridTemplateRows: `${down}px auto`,
});

it("has the whole strip when nothing in it can be pressed", () => {
  put("h1", 60, 0, 300, 44);
  expect(room().current).toEqual(at(12, 378));
});

it("stays between the header's buttons, a wide one included", () => {
  put("button", 24, 20, 68, 64);
  put("button", 249, 20, 370, 64);
  expect(room().current).toEqual(at(72, 245));
});

it("goes under a field that fills the header", () => {
  put("input", 16, 16, 374, 60);
  expect(room().current).toEqual(at(12, 378, 61));
});

it("goes over the controls when they leave it no room anywhere", () => {
  put("button", 0, 0, 390, 400);
  expect(room().current).toEqual(at(12, 378));
});

it("moves when another page or dialog opens under it", () => {
  const result = room();
  put("button", 290, 0, 334, 44);
  put("button", 334, 0, 378, 44);
  act(() => void vi.advanceTimersByTime(500));
  expect(result.current).toEqual(at(12, 286));
});
