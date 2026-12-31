import type { ReactNode } from "react";
import { dismissToast, showToast } from "./store";
import type { ToastId, ToastOptions, ToastRecord } from "./types";

type Show = (title: ReactNode, options?: ToastOptions) => ToastId;

interface PromiseToast<T> extends Pick<ToastOptions, "id" | "scope"> {
  loading: ReactNode;
  success: ReactNode | ((value: T) => ReactNode);
  error: ReactNode | ((error: unknown) => ReactNode);
}

/** One toast that follows `work` from its start to its outcome. */
function promise<T>(work: Promise<T>, { loading, success, error, ...options }: PromiseToast<T>) {
  const id = showToast("loading", loading, options);
  work.then(
    (value) =>
      showToast("success", typeof success === "function" ? success(value) : success, { id }),
    (reason: unknown) =>
      showToast("error", typeof error === "function" ? error(reason) : error, { id }),
  );
  return id;
}

const show =
  (tone: ToastRecord["tone"]): Show =>
  (title, options) =>
    showToast(tone, title, options);

/**
 * The app's notifications, drawn by `<Toaster />` (`components/toaster/`).
 * What each tone is for, and which toasts carry a `scope`: DESIGN.md "Toasts".
 */
export const toast = Object.assign(show("neutral"), {
  success: show("success"),
  info: show("info"),
  warning: show("warning"),
  error: show("error"),
  /** Work in progress: stays until its outcome is shown under the same id. */
  loading: show("loading"),
  promise,
  dismiss: dismissToast,
});
