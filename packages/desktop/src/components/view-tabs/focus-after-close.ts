const KEPT_FOCUS = "data-focus-after-close";

/**
 * Focuses the tab that takes a closed one's place. Until it is picked
 * or left, a view that hands the focus to its content on each change must not take
 * it away: the next key would land in there.
 */
export function focusTabAfterClose(tab: HTMLElement): void {
  tab.focus();
  if (document.activeElement !== tab) return;
  tab.setAttribute(KEPT_FOCUS, "");
  const release = (): void => {
    tab.removeAttribute(KEPT_FOCUS);
    tab.removeEventListener("blur", release);
    tab.removeEventListener("click", release, true);
  };
  tab.addEventListener("blur", release);
  // Enter as well; in the capture phase, before the tab's own handler shows it.
  tab.addEventListener("click", release, true);
}

/** Whether the focus is on such a tab: content that opens must leave it there. */
export function focusKeptAfterClose(): boolean {
  return document.activeElement?.hasAttribute(KEPT_FOCUS) === true;
}
