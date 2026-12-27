import { compareAttention, type AttentionState } from "@/lib/sidebar-attention";

/**
 * Which conversations are in a grid of the agents page, and in which places.
 *
 * An agent the grid follows comes when it works or needs the user, at the end:
 * nobody already there changes place. It never leaves by itself: once finished
 * and read it stays until the user tidies up. The user can also put an agent
 * there by hand, or take one off.
 */
export interface ScreenMembers {
  /** The conversations of the grid, in place order. */
  screen: readonly number[];
  /** Put there by hand: tidying up leaves them. */
  picked: readonly number[];
  /** Taken off by hand, until they need the user again or start another turn. */
  removed: readonly RemovedMember[];
}

export interface RemovedMember {
  id: number;
  /** What it was doing when last looked at: what comes next decides its return. */
  state: AttentionState;
}

export type StateOf = (id: number) => AttentionState;

export interface SettleRules {
  /** Whether it comes by itself. */
  isFollowed: (id: number) => boolean;
  /** Whether one put there by hand stays so in this state. */
  staysPicked: (state: AttentionState) => boolean;
  /** Which of two newcomers comes first. */
  compare: (a: number, b: number) => number;
}

/**
 * The members once the agents have moved on: newcomers join at the end;
 * conversations that no longer exist leave. The same object when nothing changed.
 */
export function settleScreen<T extends ScreenMembers>(
  members: T,
  agents: readonly number[],
  stateOf: StateOf,
  { isFollowed, staysPicked, compare }: SettleRules,
): T {
  const known = new Set(agents);
  // Once idle it is simply no longer there: working again, it is a newcomer.
  const removed = keep(
    stillRemoved(members.removed, known, stateOf),
    (member) => member.state !== "idle",
  );
  const picked = keep(members.picked, (id) => known.has(id) && staysPicked(stateOf(id)));
  const kept = keep(members.screen, (id) => known.has(id));
  const taken = new Set([...kept, ...removed.map((member) => member.id)]);
  const newcomers = agents
    .filter((id) => !taken.has(id) && stateOf(id) !== "idle" && isFollowed(id))
    .sort(compare);
  const screen = newcomers.length === 0 ? kept : [...kept, ...newcomers];
  if (screen === members.screen && picked === members.picked && removed === members.removed) {
    return members;
  }
  return { ...members, screen, picked, removed };
}

/**
 * Of those taken off, the ones that stay off. One comes back when it asks
 * something new, fails, or starts another turn; the request, the failure or the
 * turn it was taken off with is not a reason. The same array when nothing moved.
 */
export function stillRemoved(
  removed: readonly RemovedMember[],
  known: ReadonlySet<number>,
  stateOf: StateOf,
): readonly RemovedMember[] {
  const next = removed.flatMap((member) => {
    const state = stateOf(member.id);
    if (!known.has(member.id) || comesBack(member.state, state)) return [];
    return state === member.state ? [member] : [{ id: member.id, state }];
  });
  const isSame = next.length === removed.length && next.every((one, i) => one === removed[i]);
  return isSame ? removed : next;
}

function comesBack(before: AttentionState, now: AttentionState): boolean {
  if (now === "waiting" || now === "failed") return before !== now;
  // From a request it goes on with the same turn; from anything else that isn't
  // work, the turn had ended.
  return now === "working" && before !== "working" && before !== "waiting";
}

function keep<T>(items: readonly T[], test: (item: T) => boolean): readonly T[] {
  return items.every(test) ? items : items.filter(test);
}

/** Put `id` there by hand: at the place `at`, else at the end. One already there keeps its place. */
export function addToScreen<T extends ScreenMembers>(members: T, id: number, at?: number): T {
  const { screen, picked, removed } = members;
  return {
    ...members,
    screen: screen.includes(id) ? screen : screen.toSpliced(at ?? screen.length, 0, id),
    picked: picked.includes(id) ? picked : [...picked, id],
    removed: removed.filter((member) => member.id !== id),
  };
}

export function removeFromScreen<T extends ScreenMembers>(
  members: T,
  id: number,
  state: AttentionState,
): T {
  const others = members.removed.filter((member) => member.id !== id);
  return {
    ...members,
    screen: members.screen.filter((candidate) => candidate !== id),
    picked: members.picked.filter((candidate) => candidate !== id),
    removed: state === "idle" ? others : [...others, { id, state }],
  };
}

/** Finished and read, and nobody asked to keep it: what tidying up takes off. */
export function isTidyable(
  members: Pick<ScreenMembers, "picked">,
  id: number,
  state: AttentionState,
  isPinned: boolean,
): boolean {
  return state === "idle" && !isPinned && !members.picked.includes(id);
}

/**
 * `items` with those of `back` in the places they had in `before`: each one after
 * the nearest of its former neighbours still there. The others don't move.
 */
export function putBackInPlace<T>(
  items: readonly T[],
  before: readonly T[],
  back: readonly T[],
): readonly T[] {
  const next = [...items];
  before.forEach((item, index) => {
    if (!back.includes(item) || next.includes(item)) return;
    const neighbour = before.slice(0, index).findLast((other) => next.includes(other));
    next.splice(neighbour === undefined ? 0 : next.indexOf(neighbour) + 1, 0, item);
  });
  return next;
}

/**
 * Undo a change of a list, whatever happened to it since: what it brought leaves,
 * what it took off goes back to its place.
 */
export function revertList<T>(
  now: readonly T[],
  before: readonly T[],
  after: readonly T[],
): readonly T[] {
  return putBackInPlace(
    now.filter((item) => before.includes(item) || !after.includes(item)),
    before,
    before.filter((item) => !after.includes(item)),
  );
}

/** Two conversations trade places; the others don't move. */
export function swapPlaces(ids: readonly number[], a: number, b: number): readonly number[] {
  if (a === b || !ids.includes(a) || !ids.includes(b)) return ids;
  return ids.map((id) => (id === a ? b : id === b ? a : id));
}

/**
 * The places of a filtered view: what matches, in the order it already had on
 * screen, then the rest. Frozen like the screen itself: a conversation that
 * stops matching stays until the filter changes or the user tidies up.
 */
export function settleFiltered(
  current: readonly number[] | null,
  screen: readonly number[],
  agents: readonly number[],
  matches: (id: number) => boolean,
  stateOf: StateOf,
): readonly number[] {
  const known = new Set(agents);
  if (current) {
    const kept = keep(current, (id) => known.has(id));
    const present = new Set(kept);
    const newcomers = agents.filter((id) => !present.has(id) && matches(id));
    return newcomers.length === 0 ? kept : [...kept, ...newcomers];
  }
  const onScreen = new Set(screen);
  const rest = agents
    .filter((id) => !onScreen.has(id) && matches(id))
    .sort((a, b) => compareAttention(stateOf(a), stateOf(b)));
  return [...screen.filter((id) => known.has(id) && matches(id)), ...rest];
}
