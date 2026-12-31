/** On `<body>` while a modal layer is open; `modal-shield.css` reads it too. */
export const MODAL_OPEN_ATTRIBUTE = "data-modal-open";

export function isModalOpen(): boolean {
  return document.body.hasAttribute(MODAL_OPEN_ATTRIBUTE);
}

/**
 * A modal layer (menu, dialog, palette) makes the page behind it inert. Radix
 * does it by writing `pointer-events: none` on `<body>`, a property every
 * element inherits: opening a layer, then closing it, restyled the whole app,
 * some 70 ms each time on a page of 20,000 elements.
 *
 * `modal-shield.css` keeps `<body>` interactive whatever Radix writes, and a
 * transparent sheet takes the pointer instead while `data-modal-open` is there.
 * It sits right after `#root`, at the layers' own `z-50`: over the app, in-place
 * overlays included, and under the layers, which are appended after it. Toasts
 * paint above it and stay usable: a toast can be closed with a dialog open
 * (`useStackEngaged` keeps that press from closing the dialog).
 */
export function installModalShield(): () => void {
  const { body } = document;
  const shield = document.createElement("div");
  shield.dataset.modalShield = "";
  body.querySelector(":scope > #root")?.after(shield);

  // Runs before the next paint, and before any other pointer event.
  const observer = new MutationObserver(() => {
    body.toggleAttribute(MODAL_OPEN_ATTRIBUTE, body.style.pointerEvents === "none");
  });
  observer.observe(body, { attributes: true, attributeFilter: ["style"] });
  return () => {
    observer.disconnect();
    shield.remove();
    body.removeAttribute(MODAL_OPEN_ATTRIBUTE);
  };
}
