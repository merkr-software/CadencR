import { useState, type ReactElement, type ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import { GuideIllustration } from "@/components/guides/illustrations/GuideIllustration";
import type { OpenGuide } from "@/components/guides/useOpenGuide";
import { SettingsRow } from "@/components/settings/SettingsRow";
import { Button } from "@/components/ui/button";
import type { Guide, GuideId } from "@/lib/guides/guide-types";
import { useUiTranslation } from "@/lib/i18n/ui";

/** One guide in a list: Settings → Guides and the "What's new" dialog. */
export function GuideListItem({
  guide,
  meta,
  action,
  divided = false,
}: {
  guide: Guide;
  /** Short facts under the description. */
  meta?: ReactNode;
  action?: ReactNode;
  divided?: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const { title, description } = guide.copy(t);
  return (
    // Names the row, so its action is not one of several identical buttons.
    <div role="group" aria-label={title}>
      <SettingsRow
        icon={
          <div
            aria-hidden
            className="w-18 shrink-0 overflow-hidden rounded-md border border-border/60"
          >
            <GuideIllustration id={guide.steps[0].illustration} still />
          </div>
        }
        label={title}
        description={
          <>
            {description}
            {meta ? <span className="mt-1 flex flex-wrap gap-x-3">{meta}</span> : null}
          </>
        }
        control={action}
        divided={divided}
      />
    </div>
  );
}

/** Takes the user to where a guide lives and plays it. */
export function GuidePlayButton({
  opener: { open, isPending },
  id,
  tour,
  label,
  variant = "outline",
}: {
  /** One for the whole list: while a guide opens, no other can. */
  opener: OpenGuide;
  id: GuideId;
  /** The guides to go on with after it (`PlayingGuide.tour`). */
  tour?: readonly GuideId[];
  label: string;
  variant?: "outline" | "default";
}): ReactElement {
  const [wasPressed, setWasPressed] = useState(false);
  const isBusy = isPending && wasPressed;
  return (
    <Button
      variant={variant}
      size="sm"
      disabled={isPending}
      aria-busy={isBusy}
      onClick={() => {
        setWasPressed(true);
        open(id, tour);
      }}
    >
      {isBusy ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> : null}
      {label}
    </Button>
  );
}
