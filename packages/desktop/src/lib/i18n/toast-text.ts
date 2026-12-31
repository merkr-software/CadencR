import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { formattingLocale } from "./formatting-locale";
import { UiTrans, useUiTranslation, type UiTranslator } from "./ui";

/** `locale`: what numbers and durations in the copy are formatted for. */
type FormatText = (t: UiTranslator, locale: string) => string;

function ToastText({ format }: { format: FormatText }): string {
  const { t, i18n } = useUiTranslation();
  return format(t, formattingLocale(i18n.language));
}

/** Keep the copy reactive without opening a new notification when the locale changes. */
export function localizedToastText(format: FormatText): ReactElement {
  return createElement(ToastText, { format });
}

/** Copy that follows the interface's language: `localizedToastText()` or `<UiTrans>`. */
export function isTranslatedText(node: ReactNode): boolean {
  return isValidElement(node) && (node.type === ToastText || node.type === UiTrans);
}
