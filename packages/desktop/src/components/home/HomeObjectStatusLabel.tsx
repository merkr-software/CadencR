import type { ReactElement } from "react";
import type { HomeObjectStatus } from "@/lib/home/home-objects";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { HOME_META_CLASS } from "./home-row";

const LABEL: Record<HomeObjectStatus, (t: UiTranslator) => string> = {
  waiting: (t) => t("workspace.home.objects.waiting", "Waiting for you"),
  unanswered: (t) => t("workspace.home.objects.unanswered", "Not answered"),
  submitted: (t) => t("workspace.home.objects.answered", "Answered"),
  dismissed: (t) => t("workspace.home.objects.dismissed", "Dismissed"),
  interrupted: (t) => t("workspace.home.objects.interrupted", "Interrupted"),
  timed_out: (t) => t("workspace.home.objects.timedOut", "Timed out"),
  failed: (t) => t("workspace.home.objects.failed", "Failed"),
};

/** What went well, and what asks for the user; the others are only told. */
const TONE: Partial<Record<HomeObjectStatus, string>> = {
  waiting: "font-medium text-(--row-tone-waiting)",
  submitted: "font-medium text-(--row-tone-unread)",
  failed: "font-medium text-(--row-tone-failed)",
};

/** Where an interactive UI stands, in a word. */
export function HomeObjectStatusLabel({ status }: { status: HomeObjectStatus }): ReactElement {
  const { t } = useUiTranslation();
  return <span className={cn(HOME_META_CLASS, TONE[status])}>{LABEL[status](t)}</span>;
}
