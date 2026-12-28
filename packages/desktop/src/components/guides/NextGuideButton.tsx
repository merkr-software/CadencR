import { useEffect, useRef, type ReactElement } from "react";
import { ArrowRightIcon, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { guideById } from "@/lib/guides/guide-catalog";
import type { GuideId } from "@/lib/guides/guide-types";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useOpenGuide } from "./useOpenGuide";

/** On the last step of a guide of a tour: goes on to the next one, by name. */
export function NextGuideButton({
  id,
  tour,
  onOpen,
}: {
  id: GuideId;
  tour: readonly GuideId[];
  onOpen: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const { open, isPending } = useOpenGuide();
  const ref = useRef<HTMLButtonElement>(null);
  // Going on is what the user came for: Enter must not end the tour instead.
  useEffect(() => ref.current?.focus({ preventScroll: true }), []);
  const Icon = isPending ? LoaderCircle : ArrowRightIcon;
  return (
    <Button
      ref={ref}
      type="button"
      size="sm"
      className="h-auto w-full justify-between gap-3 py-1.5 text-left whitespace-normal"
      // Not `disabled`, which would drop the focus, and Escape with it.
      aria-disabled={isPending}
      aria-busy={isPending}
      onClick={() => {
        if (isPending) return;
        onOpen();
        open(id, tour);
      }}
    >
      <span className="flex min-w-0 flex-col">
        <span className="text-xs font-normal opacity-80">
          {t("guides.tour.next", "Next guide")}{" "}
        </span>
        <span>{guideById(id).copy(t).title}</span>
      </span>
      <Icon
        className={isPending ? "size-3.5 shrink-0 animate-spin" : "size-3.5 shrink-0"}
        aria-hidden
      />
    </Button>
  );
}
