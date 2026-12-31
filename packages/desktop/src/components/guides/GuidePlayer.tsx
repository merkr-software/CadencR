import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import type { FocusEvent, RefObject } from "react";
import { createPortal } from "react-dom";
import { toast } from "@/lib/toast";
import { useSuppressBrowserView } from "@/lib/browser-suppression";
import { returnLostFocus } from "@/lib/focus-navigation";
import { findGuideAnchor } from "@/lib/guides/guide-anchor";
import { guideById } from "@/lib/guides/guide-catalog";
import { useGuidePreferences } from "@/lib/guides/guide-settings";
import { LAST_GUIDE_KEY, noteGuideTime } from "@/lib/guides/guide-storage";
import type { Guide, GuideOrigin, GuideStepCopy } from "@/lib/guides/guide-types";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useGuideStore, type PlayingGuide } from "@/stores/guide-store";
import { GuideCard } from "./GuideCard";
import { GuideFrame, GuideRing } from "./GuideFrame";
import { NextGuideButton } from "./NextGuideButton";
import {
  ANCHOR_NEXT_MS,
  ANCHOR_SEARCH_MS,
  useGuideTarget,
  type GuideTarget,
} from "./useGuideTarget";
import { useGuideTour } from "./useGuideTour";
import { useModalOpen } from "./useModalOpen";

/** The guide being played: its card beside the element it explains. */
export function GuidePlayer({ playing }: { playing: PlayingGuide }): ReactElement | null {
  const { t } = useUiTranslation();
  // As it opens too: the app may quit with the guide on screen.
  useEffect(() => {
    noteGuideTime(LAST_GUIDE_KEY);
    return () => noteGuideTime(LAST_GUIDE_KEY);
  }, []);
  const guide = guideById(playing.id);
  const index = Math.min(playing.step, guide.steps.length - 1);
  const step = guide.steps[index];
  const { target, isShown, hasShown, hasMoved, go, close, disable } = usePlayback(
    guide,
    index,
    playing,
  );
  const isModalOpen = useModalOpen();
  const isVisible = isShown && !isModalOpen;
  useSuppressBrowserView(isVisible);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const focus = useGuideFocus(playing.origin, isVisible, primaryRef, target.element);
  const copy = step.copy(t);
  const tour = useGuideTour(playing);
  const closeCard = (end: () => void): void => {
    focus.restore();
    end();
  };
  const leave = (): void => {
    close(true);
    tour.sayWhatIsLeft();
  };
  return createPortal(
    <>
      {/* A guide the user asked for takes the focus, which reads its first step. */}
      {(playing.origin === "auto" || hasMoved) && <Announcement copy={isVisible ? copy : null} />}
      {isVisible && target.rect && <GuideRing rect={target.rect} />}
      {hasShown && (
        <GuideFrame anchor={target.element} isHidden={!isVisible}>
          <GuideCard
            illustration={step.illustration}
            title={copy.title}
            body={copy.body}
            shortcut={step.shortcut}
            tourProgress={tour.progress}
            nextGuide={
              tour.next && (
                <NextGuideButton id={tour.next} tour={playing.tour} onOpen={tour.markSeen} />
              )
            }
            step={index}
            stepCount={guide.steps.length}
            isFocusWithin={focus.isWithin}
            primaryRef={primaryRef}
            onFocus={focus.onFocus}
            onBlur={focus.onBlur}
            onBack={() => {
              // The button may leave with the first step.
              primaryRef.current?.focus();
              go(index - 1);
            }}
            onNext={() => (index < guide.steps.length - 1 ? go(index + 1) : closeCard(leave))}
            onClose={() => closeCard(leave)}
            onDisable={playing.origin === "auto" ? () => closeCard(disable) : undefined}
          />
        </GuideFrame>
      )}
    </>,
    document.body,
  );
}

/** Said politely: what a step says when no focus comes to read it. */
function Announcement({ copy }: { copy: GuideStepCopy | null }): ReactElement {
  const message = copy ? `${copy.title}. ${copy.body}` : "";
  // A live region is read when its content changes: it appears empty first.
  const [text, setText] = useState("");
  useEffect(() => setText(message), [message]);
  return (
    <div role="status" className="sr-only">
      {text}
    </div>
  );
}

/** The nearest step from `from`, going `direction`, whose element is on screen. */
function anchoredStep(guide: Guide, from: number, direction: 1 | -1): number | null {
  for (let index = from + direction; guide.steps[index]; index += direction) {
    if (findGuideAnchor(guide.steps[index].anchor)) return index;
  }
  return null;
}

interface Playback {
  target: GuideTarget;
  /** The current step has somewhere to be drawn. */
  isShown: boolean;
  /** A step was drawn before: the card stays mounted while the next is found. */
  hasShown: boolean;
  /** The user went to another step. */
  hasMoved: boolean;
  go: (step: number) => void;
  close: (seen: boolean) => void;
  disable: () => void;
}

/** Where the current step hangs, and what becomes of the guide when it cannot. */
function usePlayback(guide: Guide, index: number, { origin }: PlayingGuide): Playback {
  const { t } = useUiTranslation();
  const { markSeen, setEnabled } = useGuidePreferences();
  const direction = useRef<1 | -1>(1);
  const [hasShown, setHasShown] = useState(false);
  const [hasMoved, setHasMoved] = useState(false);
  const close = (seen: boolean): void => {
    if (seen) markSeen(guide.id);
    useGuideStore.getState().close();
  };
  const go = (step: number): void => {
    direction.current = step < index ? -1 : 1;
    setHasMoved(true);
    useGuideStore.getState().goTo(step);
  };
  const searchMs = hasShown ? ANCHOR_NEXT_MS : ANCHOR_SEARCH_MS;
  const target = useGuideTarget(guide.steps[index].anchor, searchMs, (wasFound) => {
    // A replay always shows: the card stands alone instead.
    if (origin === "user") return;
    // The surface left: the user has not seen the guide.
    if (wasFound) return close(false);
    const next =
      anchoredStep(guide, index, direction.current) ??
      (direction.current < 0 ? anchoredStep(guide, index, 1) : null);
    if (next !== null) return go(next);
    // Asking for what follows what was shown, with nothing left, ends it.
    close(hasShown && direction.current > 0);
  });
  const isShown = target.status === "found" || (origin === "user" && target.status === "missing");
  useLayoutEffect(() => {
    if (isShown) setHasShown(true);
  }, [isShown]);
  const disable = (): void => {
    close(true);
    void setEnabled(false).then((isSaved) => {
      if (!isSaved) return;
      toast(
        t("guides.card.disabledToast", "Guides are off. Turn them back on in Settings → Guides."),
      );
    });
  };
  return { target, isShown, hasShown: hasShown || isShown, hasMoved, go, close, disable };
}

interface GuideFocus {
  isWithin: boolean;
  onFocus: (event: FocusEvent<HTMLDivElement>) => void;
  onBlur: (event: FocusEvent<HTMLDivElement>) => void;
  /** Call before the card goes. */
  restore: () => void;
}

/** A guide the user asked for takes the focus; either way it gives it back. */
function useGuideFocus(
  origin: GuideOrigin,
  isVisible: boolean,
  primaryRef: RefObject<HTMLButtonElement | null>,
  anchor: HTMLElement | null,
): GuideFocus {
  const [isWithin, setIsWithin] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const previousRef = useRef<Element | null>(null);
  const taken = useRef(false);
  useEffect(() => {
    if (origin !== "user" || !isVisible || taken.current) return;
    taken.current = true;
    // The way on to the next guide may have taken it already.
    if (cardRef.current?.contains(document.activeElement)) return;
    primaryRef.current?.focus({ preventScroll: true });
  }, [isVisible, origin, primaryRef]);
  return {
    isWithin,
    onFocus: (event) => {
      cardRef.current = event.currentTarget;
      const from = event.relatedTarget;
      if (from instanceof Element && !event.currentTarget.contains(from)) {
        previousRef.current = from;
      }
      setIsWithin(true);
    },
    onBlur: (event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setIsWithin(false);
    },
    restore: () => {
      const previous = previousRef.current;
      returnLostFocus(cardRef.current, previous?.isConnected ? previous : anchor, {
        preventScroll: true,
      });
    },
  };
}
