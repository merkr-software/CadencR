// DOM-only test setup. Loaded by `test-setup.ts` only when the file runs in a
// DOM environment (happy-dom or jsdom: every `.test.tsx`, plus `.test.ts` files
// that opt in with an `@vitest-environment` docblock). Node-environment tests
// skip it, so they never pay for importing jest-dom, Testing Library, or React
// DOM. Stubs below are unconditional so both DOM implementations behave alike.

import "@testing-library/jest-dom/vitest";
import { setImmediate } from "node:timers/promises";
import { vi, afterEach } from "vitest";
import { getInFlightApiCount } from "./api/in-flight";

// A DOM test may only need storage, events or layout. Capture cleanup when a
// test or one of its helpers imports RTL, returning the real module unchanged.
// Register afterEach here so its ordering also holds for late dynamic imports.
let cleanup: (() => void) | undefined;
vi.mock(import("@testing-library/react"), async (importOriginal) => {
  const library = await importOriginal();
  cleanup = library.cleanup;
  return library;
});

afterEach(async () => {
  // happy-dom sends XHR through node:http. Unmounting in the same turn can
  // abort ClientRequest before MSW sees its socket. Yield to Node's check
  // phase, without waiting for delayed handlers or advancing fake timers.
  if ("happyDOM" in window && getInFlightApiCount() > 0) await setImmediate();
  cleanup?.();
});

// ---------------------------------------------------------------------------
// window.matchMedia
// ---------------------------------------------------------------------------

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(), // deprecated
    removeListener: vi.fn(), // deprecated
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

// ---------------------------------------------------------------------------
// ResizeObserver
// ---------------------------------------------------------------------------

class MockResizeObserver {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
}

Object.defineProperty(window, "ResizeObserver", {
  writable: true,
  value: MockResizeObserver,
});

// ---------------------------------------------------------------------------
// IntersectionObserver
// ---------------------------------------------------------------------------

class MockIntersectionObserver {
  root = null;
  rootMargin = "";
  thresholds = [];
  private callback: IntersectionObserverCallback;

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
  }

  observe = vi.fn((el: Element) => {
    // Immediately fire the callback with isIntersecting: true so that
    // useNearViewport resolves to true in tests, causing all DiffFileBlocks
    // to render their full content as before.
    this.callback(
      [{ isIntersecting: true, target: el } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  });
  unobserve = vi.fn();
  disconnect = vi.fn();
  takeRecords = vi.fn(() => []);
}

Object.defineProperty(window, "IntersectionObserver", {
  writable: true,
  value: MockIntersectionObserver,
});

// ---------------------------------------------------------------------------
// scrollIntoView (not implemented by the test DOMs)
// ---------------------------------------------------------------------------

window.HTMLElement.prototype.scrollIntoView = vi.fn();

// ---------------------------------------------------------------------------
// Canvas (for components that use canvas text measurement)
// ---------------------------------------------------------------------------

HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
  font: "",
  measureText: vi.fn(() => ({ width: 100 })),
  fillText: vi.fn(),
  clearRect: vi.fn(),
  fillRect: vi.fn(),
})) as unknown as typeof HTMLCanvasElement.prototype.getContext;
