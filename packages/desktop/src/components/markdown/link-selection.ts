/**
 * Dragging across link text to select it finishes with a click on the link;
 * opening it then would throw the selection away.
 */
export function isSelectingLinkText(link: HTMLElement): boolean {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return false;
  for (let i = 0; i < selection.rangeCount; i++) {
    if (selection.getRangeAt(i).intersectsNode(link)) return true;
  }
  return false;
}
