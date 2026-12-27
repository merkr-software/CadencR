import type { MouseEvent, PointerEvent } from "react";

const CARD = "[data-composer-card]";
/** What the composer moves as it opens and folds: all that is below the transcript, and the prompt rail. */
const MOVED = "[data-stream-dissolve] ~ *, [data-stream-dissolve] nav";

/** The control a press is meant for, if it is for one. */
export function pressedControl(target: EventTarget): Element | null {
  return target instanceof Element ? target.closest("button, a, nav") : null;
}

/*
 * A pane's composer opens with the focus and folds without it (`agents-view.css`).
 * A press moves the focus: what it is meant for would leave the pointer before
 * it is released, and the click would be lost. So a control that moves with the
 * composer is pressed without opening or folding it.
 */

/** A menu keeps the composer open and closes on any press: its button takes the focus over. */
export function keepMenuComposerOpen(event: PointerEvent<HTMLElement>): void {
  const card = event.currentTarget.querySelector(CARD);
  if (!card || card.contains(document.activeElement) || !movedControl(event.target)) return;
  card.querySelector<HTMLElement>('[aria-expanded="true"]')?.focus({ preventScroll: true });
}

/** Leaves the focus in an open composer, and keeps it out of a folded one. */
export function holdComposer(event: MouseEvent<HTMLElement>): void {
  const pane = event.currentTarget;
  const card = pane.querySelector(CARD);
  const control = movedControl(event.target);
  if (!card || !control) return;
  const isWriting = card.contains(document.activeElement);
  if (isWriting === card.contains(control)) return;
  event.preventDefault();
  if (!isWriting) pane.focus({ preventScroll: true });
}

function movedControl(target: EventTarget): Element | null {
  const control = pressedControl(target);
  return control?.closest(MOVED) ? control : null;
}
