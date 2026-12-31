import { isValidElement, type ReactNode } from "react";
import type { ToastOptions, ToastTone } from "./types";

/**
 * What a toast says, as a string two identical toasts share. `null` for one
 * that is never merged with another: a part of it can't be compared (an element
 * drawn by a component whose props aren't plain values), or it stands for its
 * own event: a button acts on it (two "Undo" don't undo the same thing), an
 * outcome will replace it (two works in progress don't end together).
 */
export function toastSignature(
  tone: ToastTone,
  title: ReactNode,
  { description, scope, action, cancel }: ToastOptions,
): string | null {
  if (action || cancel || tone === "loading") return null;
  const parts = [title, description].map(nodeText);
  if (parts.includes(null)) return null;
  return JSON.stringify([tone, ...parts, scope?.projectId ?? null, scope?.featureId ?? null]);
}

function nodeText(node: ReactNode): string | null {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (!isValidElement<Record<string, unknown>>(node)) return null;
  // `<UiTrans i18nKey defaults values />`: its copy is its props.
  const { i18nKey, values, count } = node.props;
  return typeof i18nKey === "string" ? JSON.stringify([i18nKey, values, count]) : null;
}
