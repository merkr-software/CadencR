import { animationsDisabled } from "@/lib/animations/animations-disabled";
import type { SidebarWorkspaceDirection } from "@/lib/sidebar-workspaces";

const WHEEL_END_DELAY_MS = 140;
const HORIZONTAL_RATIO = 1.4;
const AXIS_SLOP = 4;
const SWITCH_DISTANCE = 48;
const SNAP_DURATION_MS = 180;

function hasHorizontalScroll(target: EventTarget | null, sidebar: HTMLElement): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest("input, textarea, [contenteditable]")) return true;
  for (
    let element: Element | null = target;
    element && element !== sidebar;
    element = element.parentElement
  ) {
    if (element.scrollWidth <= element.clientWidth) continue;
    const { overflowX } = getComputedStyle(element);
    if (overflowX === "auto" || overflowX === "scroll") return true;
  }
  return false;
}

function isTrackpadWheel(event: WheelEvent): boolean {
  return (
    !event.defaultPrevented &&
    event.deltaMode === WheelEvent.DOM_DELTA_PIXEL &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey
  );
}

function trackMotion(track: HTMLElement, paint: (progress: number) => void) {
  let frame = 0;
  let latest = 0;
  let painted = 0;
  let snapping = false;

  const cancelFrame = (): void => {
    window.cancelAnimationFrame(frame);
    frame = 0;
    snapping = false;
  };
  const stop = (): void => {
    cancelFrame();
    track.style.removeProperty("transform");
  };
  const draw = (distance: number, width: number): void => {
    painted = distance;
    track.style.transform = `translateX(${-distance}px)`;
    paint(Math.abs(distance) / width);
  };

  return {
    move(distance: number, width: number): void {
      latest = distance;
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        draw(latest, width);
      });
    },
    snap(from: number, to: number, width: number, finish: () => void): void {
      cancelFrame();
      const animate = !animationsDisabled();
      if (from === to || !animate) {
        if (animate) draw(to, width);
        stop();
        finish();
        return;
      }
      draw(from, width);
      snapping = true;
      let start: number | undefined;
      const tick = (timestamp: number): void => {
        start ??= timestamp;
        const progress = Math.min(1, (timestamp - start) / SNAP_DURATION_MS);
        const eased = 1 - (1 - progress) ** 4;
        draw(from + (to - from) * eased, width);
        if (progress < 1) {
          frame = window.requestAnimationFrame(tick);
        } else {
          stop();
          finish();
        }
      };
      frame = window.requestAnimationFrame(tick);
    },
    interrupt(): number | undefined {
      if (!snapping) return undefined;
      cancelFrame();
      return painted;
    },
    stop,
  };
}

interface SwipeCallbacks {
  showNeighbor: (direction: SidebarWorkspaceDirection) => void;
  paint: (progress: number) => void;
  finish: (direction?: SidebarWorkspaceDirection) => void;
}

interface WheelSequence {
  axis: "undecided" | "native" | "workspace";
  distance: number;
  vertical: number;
  width: number;
  preview?: SidebarWorkspaceDirection;
}

function startSequence(sidebar: HTMLElement, track: HTMLElement, event: WheelEvent): WheelSequence {
  const width = track.clientWidth;
  return {
    axis: width > 0 && !hasHorizontalScroll(event.target, sidebar) ? "undecided" : "native",
    distance: 0,
    vertical: 0,
    width,
  };
}

function updateAxis(sequence: WheelSequence): void {
  const horizontal = Math.abs(sequence.distance);
  if (horizontal >= AXIS_SLOP && horizontal > sequence.vertical * HORIZONTAL_RATIO) {
    sequence.axis = "workspace";
  } else if (sequence.vertical >= AXIS_SLOP && sequence.vertical >= horizontal) {
    sequence.axis = "native";
  }
}

/** A wheel sequence owns one axis and at most one workspace page on either side. */
export function listenForSidebarWorkspaceSwipe(
  sidebar: HTMLElement,
  track: HTMLElement,
  { showNeighbor, paint, finish }: SwipeCallbacks,
): () => void {
  const motion = trackMotion(track, paint);
  let timer = 0;
  let sequence: WheelSequence | undefined;

  const settle = (): void => {
    if (sequence?.axis !== "workspace") {
      sequence = undefined;
      return;
    }
    const { distance, width } = sequence;
    const direction = Math.abs(distance) < SWITCH_DISTANCE ? undefined : distance < 0 ? -1 : 1;
    motion.snap(distance, (direction ?? 0) * width, width, () => {
      sequence = undefined;
      finish(direction);
    });
  };

  const onWheel = (event: WheelEvent): void => {
    if (!isTrackpadWheel(event)) return;
    if (sequence?.axis === "workspace" && Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
    sequence ??= startSequence(sidebar, track, event);
    window.clearTimeout(timer);
    // WheelEvent has no touch phase. Silence at the end of input and momentum
    // is the signal to snap, with later wheel input allowed to interrupt it.
    timer = window.setTimeout(settle, WHEEL_END_DELAY_MS);
    if (sequence.axis === "native") return;
    if (sequence.axis === "workspace") {
      sequence.distance = motion.interrupt() ?? sequence.distance;
    }
    sequence.distance += event.deltaX;
    sequence.vertical += Math.abs(event.deltaY);
    if (sequence.axis === "undecided") updateAxis(sequence);
    if (sequence.axis !== "workspace") return;

    // Consume the horizontal motion before Chromium handles it as navigation.
    event.preventDefault();
    const { width } = sequence;
    sequence.distance = Math.min(width, Math.max(-width, sequence.distance));
    if (animationsDisabled()) return;
    const direction = sequence.distance === 0 ? sequence.preview : sequence.distance < 0 ? -1 : 1;
    if (direction && sequence.preview !== direction) {
      sequence.preview = direction;
      showNeighbor(direction);
    }
    motion.move(sequence.distance, width);
  };

  sidebar.addEventListener("wheel", onWheel, { passive: false });
  return () => {
    sidebar.removeEventListener("wheel", onWheel);
    window.clearTimeout(timer);
    motion.stop();
  };
}
