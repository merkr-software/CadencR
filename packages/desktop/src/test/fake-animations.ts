interface TranslateKeyframes {
  /** `translateY(…px)` */
  transform: string[];
  offset: number[];
}

/**
 * What `keyframes` show at `progress` (0 to 1), linear between them, as a browser
 * plays them: of those at the same offset, the last one starts the next interval.
 */
export function translateYAt({ transform, offset }: TranslateKeyframes, progress: number): number {
  const valueAt = (index: number): number =>
    Number(/^translateY\(([\d.]+)px\)$/.exec(transform[index])?.[1]);
  const from = offset.findLastIndex((start) => start <= progress);
  const share = (progress - offset[from]) / (offset[from + 1] - offset[from]);
  return valueAt(from) + (valueAt(from + 1) - valueAt(from)) * share;
}

/**
 * The part of the Web Animations API a glide uses, which happy-dom lacks:
 * animations of `transform` between `translateY` keyframes with offsets,
 * played on `document.timeline`, whose time is `now()`.
 */
export class FakeAnimations {
  private readonly playing = new Set<FakeAnimation>();

  constructor(private readonly now: () => number) {}

  install(): void {
    const { playing, now } = this;
    Object.defineProperty(document, "timeline", {
      configurable: true,
      value: {
        get currentTime() {
          return now();
        },
      },
    });
    HTMLElement.prototype.animate = function (keyframes, options) {
      const animation = new FakeAnimation(this, keyframes, options, now(), (over) =>
        playing.delete(over),
      );
      playing.add(animation);
      return animation as unknown as Animation;
    };
  }

  /** The animations of `element` under way. */
  of(element: Element): FakeAnimation[] {
    return [...this.playing].filter((animation) => animation.element === element);
  }

  /** How far `element` is translated down at this time: the last animation started wins. */
  translateY(element: Element): number {
    return this.of(element).at(-1)?.valueAt(this.now()) ?? 0;
  }
}

class FakeAnimation {
  readonly duration: number;
  private readonly keyframes: TranslateKeyframes;
  private readonly fillsBackwards: boolean;

  constructor(
    readonly element: Element,
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options: number | KeyframeAnimationOptions | undefined,
    public startTime: number,
    private readonly onCancel: (animation: FakeAnimation) => void,
  ) {
    this.keyframes = keyframes as unknown as TranslateKeyframes;
    this.fillsBackwards = typeof options === "object" && options.fill === "backwards";
    this.duration = Number(typeof options === "object" ? options.duration : options);
  }

  valueAt(time: number): number {
    const progress = (time - this.startTime) / this.duration;
    if (progress >= 1 || (progress < 0 && !this.fillsBackwards)) return 0;
    return translateYAt(this.keyframes, Math.max(0, progress));
  }

  cancel(): void {
    this.onCancel(this);
  }
}
