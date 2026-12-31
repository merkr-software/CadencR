import type { MouseEvent, ReactNode } from "react";

export type ToastTone = "neutral" | "success" | "info" | "warning" | "error" | "loading";
export type ToastId = string | number;

/** Where a toast's work ran. A conversation alone resolves its own project. */
export interface ToastScope {
  projectId?: number | null;
  featureId?: number | null;
}

export interface ToastAction {
  label: ReactNode;
  /**
   * The toast closes once this returns, unless the click is prevented or the
   * handler showed another stage of the same toast.
   */
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}

export interface ToastOptions {
  /**
   * One toast per id: showing it again replaces everything but its scope,
   * which stays the operation's. Without one, a toast that says exactly the
   * same thing as a toast on screen counts on it instead of adding a card,
   * unless it has a button: give those an id when they can repeat.
   */
  id?: ToastId;
  description?: ReactNode;
  /**
   * The project, and the conversation when there is one, the toast is about.
   * Give it whenever there is one: DESIGN.md "Toasts".
   */
  scope?: ToastScope;
  action?: ToastAction;
  cancel?: ToastAction;
  /** Milliseconds on screen; `Infinity` waits for the user. Defaults by tone (`lifetime.ts`). */
  duration?: number;
  /** The user closed it (not a timeout, not `toast.dismiss`). */
  onDismiss?: () => void;
}

export interface ToastRecord extends Omit<ToastOptions, "id"> {
  id: ToastId;
  tone: ToastTone;
  title: ReactNode;
  /** How many times the same toast was shown while this one was on screen. */
  count: number;
  /**
   * Its rank among everything shown so far, the latest the highest. A new one
   * each time the toast is shown again, which restarts its time on screen.
   */
  revision: number;
  /** What it says, as text; `null` when it can't be compared (see `signature.ts`). */
  signature: string | null;
  /** On its way out: drawn until its exit has played, gone for everything else. */
  leaving: boolean;
}
