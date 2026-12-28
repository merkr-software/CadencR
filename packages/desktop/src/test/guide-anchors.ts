import { vi } from "vitest";
import { guideAnchor } from "@/lib/guides/guide-anchor";
import type { GuideAnchorId } from "@/lib/guides/guide-types";

/** happy-dom lays nothing out: every anchor gets a box, and `hidden` hides it. */
export function stubGuideLayout(): void {
  Object.defineProperty(HTMLElement.prototype, "checkVisibility", {
    configurable: true,
    value(this: HTMLElement): boolean {
      return this.closest("[hidden]") === null;
    },
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(100, 100, 120, 24),
  );
}

export function addGuideAnchor(id: GuideAnchorId, parent: Element = document.body): HTMLElement {
  const element = document.createElement("button");
  element.textContent = id;
  for (const [name, value] of Object.entries(guideAnchor(id))) element.setAttribute(name, value);
  parent.append(element);
  return element;
}
