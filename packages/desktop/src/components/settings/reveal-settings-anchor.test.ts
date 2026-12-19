// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { revealSettingsAnchor, showSettingsTarget, stopSettling } from "./reveal-settings-anchor";

afterEach(() => {
  document.body.innerHTML = "";
});

function setup(): HTMLElement {
  // The app shell's resizable sidebar panel is `#sidebar`, ahead of the page.
  document.body.innerHTML = `
    <div id="sidebar">app sidebar</div>
    <main><section id="sidebar">settings group</section></main>`;
  const main = document.querySelector("main");
  if (!main) throw new Error("no main");
  return main;
}

describe("revealSettingsAnchor", () => {
  it("outlines the anchor inside the settings page, never app chrome sharing its id", () => {
    const main = setup();
    expect(revealSettingsAnchor("sidebar", main)).toBe(true);
    expect(main.querySelector("section")).toHaveAttribute("data-settings-flash");
    expect(document.body.firstElementChild).not.toHaveAttribute("data-settings-flash");
  });

  it("drops the outline after its animation", () => {
    vi.useFakeTimers();
    const main = setup();
    revealSettingsAnchor("sidebar", main);
    vi.advanceTimersByTime(1600);
    expect(main.querySelector("section")).not.toHaveAttribute("data-settings-flash");
    vi.useRealTimers();
  });

  it("reports an anchor the page doesn't render, so the caller shows the top", () => {
    const main = setup();
    main.scrollTop = 300;
    expect(revealSettingsAnchor('no-such"anchor', main)).toBe(false);
    showSettingsTarget(main, "no-such-anchor");
    expect(main.scrollTop).toBe(0);
  });

  it("keeps the anchor at the top while the page settles, until the user scrolls", async () => {
    const main = setup();
    const section = main.querySelector("section");
    if (!section) throw new Error("no section");
    const scroll = vi.fn();
    section.scrollIntoView = scroll;
    const settle = (): Promise<void> => Promise.resolve();
    showSettingsTarget(main, "sidebar");
    expect(scroll).toHaveBeenCalledTimes(1);
    // A group above finished loading: the anchor is brought back to the top.
    main.prepend(document.createElement("div"));
    await settle();
    expect(scroll).toHaveBeenCalledTimes(2);
    main.dispatchEvent(new Event("wheel"));
    main.prepend(document.createElement("div"));
    await settle();
    expect(scroll).toHaveBeenCalledTimes(2);
  });

  it("follows the anchor when a loading group replaces it, and stops with the page", async () => {
    const main = setup();
    const settle = (): Promise<void> => Promise.resolve();
    showSettingsTarget(main, "sidebar");
    // The group's loading row gives way to its content, under the same id.
    const replacement = document.createElement("section");
    replacement.id = "sidebar";
    const scroll = vi.fn();
    replacement.scrollIntoView = scroll;
    main.querySelector("section")?.replaceWith(replacement);
    await settle();
    expect(scroll).toHaveBeenCalledTimes(1);
    stopSettling(main);
    main.prepend(document.createElement("div"));
    await settle();
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it("stops following once the page had time to settle", async () => {
    vi.useFakeTimers();
    try {
      const main = setup();
      const section = main.querySelector("section");
      if (!section) throw new Error("no section");
      const scroll = vi.fn();
      section.scrollIntoView = scroll;
      showSettingsTarget(main, "sidebar");
      vi.advanceTimersByTime(2000);
      main.prepend(document.createElement("div"));
      await Promise.resolve();
      expect(scroll).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
