import { create } from "zustand";
import { rowIsWaiting } from "@/hooks/feature-gate-transport";
import {
  usePendingGatePopoverStore,
  type OpenGatePopover,
} from "@/stores/pending-gate-popover-store";

interface RowDetailsState {
  /** The row whose details show, by a key of its own: one conversation can have several rows. */
  open: { key: string } | null;
  /** Whether the details list each process, from one row to the next until the app quits. */
  processesShown: boolean;
}

export const useRowDetailsStore = create<RowDetailsState>(() => ({
  open: null,
  processesShown: false,
}));

export function toggleProcesses(): void {
  useRowDetailsStore.setState(({ processesShown }) => ({ processesShown: !processesShown }));
}

/** Hover intent: the pointer crosses the sidebar all day long. */
const OPEN_DELAY_MS = 400;
/** From one row's popover to the next, and long enough to cross a row on the way to it. */
const SWITCH_DELAY_MS = 200;
/** Time to travel from the row to its popover. */
const CLOSE_DELAY_MS = 250;

let timer: ReturnType<typeof setTimeout> | undefined;
/** The row the pointer or the focus is on. */
let enteredKey: string | null = null;
/**
 * Whether the pointer is on the popover. A fast one goes there straight from the
 * row, and is told to arrive (React) before it is told to have left (the row).
 */
let onPopover = false;
/** The row the user acted on: its details stay away until the pointer has left it. */
let dismissedKey: string | null = null;
/** The card, opened by itself, that a hovered row's quick reply took the place of. */
let replacedCard: OpenGatePopover | null = null;

function later(delay: number, act: () => void): void {
  clearTimeout(timer);
  timer = setTimeout(act, delay);
}

export function closeRowDetails(): void {
  clearTimeout(timer);
  if (useRowDetailsStore.getState().open) useRowDetailsStore.setState({ open: null });
}

/** The quick reply a waiting row opens in place of its details. */
export type RowQuickReply = Pick<OpenGatePopover, "featureId" | "surface">;

/**
 * The pointer or the focus came to a row. Once it has stayed, the row opens
 * its quick reply when it waits for an answer (`quickReply`, asked then), else
 * its details. Neither takes over a quick reply the user is answering.
 */
export function enterRow(key: string, quickReply: () => RowQuickReply | null): void {
  enteredKey = key;
  onPopover = false;
  if (dismissedKey === key) return;
  const { open } = useRowDetailsStore.getState();
  if (open?.key === key) return clearTimeout(timer);
  const switches = open !== null || hoveredReply() !== null;
  later(switches ? SWITCH_DELAY_MS : OPEN_DELAY_MS, () => {
    const reply = quickReply();
    if (usePendingGatePopoverStore.getState().open?.origin === "user") return closeRowDetails();
    if (reply) return openHoveredReply(reply);
    closeHoveredReply();
    useRowDetailsStore.setState({ open: { key } });
  });
}

export function leaveRow(key: string): void {
  if (enteredKey === key) enteredKey = null;
  if (dismissedKey === key) dismissedKey = null;
  if (!onPopover) leaveRowPopover();
}

/** The pointer is on the popover the row opened, its details or its quick reply. */
export function holdRowPopover(): void {
  onPopover = true;
  clearTimeout(timer);
}

export function leaveRowPopover(): void {
  onPopover = false;
  later(CLOSE_DELAY_MS, () => {
    closeRowDetails();
    closeHoveredReply();
  });
}

/** Whether a row that opens a popover by itself is being pointed at: it decides when that closes. */
export function isRowEntered(): boolean {
  return enteredKey !== null;
}

/** A press, or Enter, on a row: the user acts on it, and no longer reads about it. */
export function dismissRow(key: string): void {
  dismissedKey = key;
  closeRowDetails();
}

/** A row left the screen (a scroll, a fold): its details go with it. */
export function releaseRow(key: string): void {
  // Still resting on it: what that was about to open has no row any more.
  if (enteredKey === key) leaveRow(key);
  if (dismissedKey === key) dismissedKey = null;
  if (useRowDetailsStore.getState().open?.key === key) closeRowDetails();
}

function hoveredReply(): OpenGatePopover | null {
  const { open } = usePendingGatePopoverStore.getState();
  return open?.origin === "hover" ? open : null;
}

function openHoveredReply(reply: RowQuickReply): void {
  closeRowDetails();
  const { open, openGate } = usePendingGatePopoverStore.getState();
  // Its card is up already, here or on another row of the same conversation.
  if (open?.featureId === reply.featureId) return;
  if (open?.origin === "auto") replacedCard = open;
  openGate({ ...reply, origin: "hover" });
}

function closeHoveredReply(): void {
  const reply = hoveredReply();
  if (reply) usePendingGatePopoverStore.getState().releaseGate(reply.featureId, reply.surface);
}

usePendingGatePopoverStore.subscribe(({ open, openGate }, previous) => {
  // A quick reply that opens asks for an answer, in the very place the details take.
  if (open && open !== previous.open) closeRowDetails();
  if (open?.origin === "hover") return;
  // The card a hover had replaced comes back, while its conversation still waits.
  const card = replacedCard;
  replacedCard = null;
  if (open === null && card && rowIsWaiting(card.featureId)) openGate(card);
});
