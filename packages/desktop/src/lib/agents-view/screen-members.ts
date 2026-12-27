import { compareAttention, type AttentionState } from "@/lib/sidebar-attention";

/**
 * Which conversations are on the agents page, and in which places.
 *
 * An agent comes on screen when it works or needs the user, at the end: nobody
 * already there changes place. It never leaves by itself: once finished and
 * read it stays until the user tidies up. The user can also put an agent there
 * by hand, or take one off.
 */
export interface ScreenMembers {
  /** The conversations on screen, in place order. */
  screen: readonly number[];
  /** Put there by hand while idle: tidying up leaves them. */
  added: readonly number[];
  /** Taken off by hand, until they need the user again or start another turn. */
  removed: readonly RemovedMember[];
}

export interface RemovedMember {
  id: number;
  /** What it was doing when last looked at: what comes next decides its return. */
  state: AttentionState;
}

export type StateOf = (id: number) => AttentionState;

/**
 * The members once the agents have moved on: newcomers join at the end, the
 * most urgent first; conversations that no longer exist leave. The same object
 * when nothing changed.
 */
export function settleScreen(
  members: ScreenMembers,
  agents: readonly number[],
  stateOf: StateOf,
): ScreenMembers {
  const known = new Set(agents);
  // Once idle it is simply no longer there: working again, it is a newcomer.
  const removed = keep(
    stillRemoved(members.removed, known, stateOf),
    (member) => member.state !== "idle",
  );
  const added = keep(members.added, (id) => known.has(id) && stateOf(id) === "idle");
  const kept = keep(members.screen, (id) => known.has(id));
  const taken = new Set([...kept, ...removed.map((member) => member.id)]);
  const newcomers = agents
    .filter((id) => !taken.has(id) && stateOf(id) !== "idle")
    .sort((a, b) => compareAttention(stateOf(a), stateOf(b)));
  const screen = newcomers.length === 0 ? kept : [...kept, ...newcomers];
  if (screen === members.screen && added === members.added && removed === members.removed) {
    return members;
  }
  return { screen, added, removed };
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

export function addToScreen(
  members: ScreenMembers,
  id: number,
  state: AttentionState,
): ScreenMembers {
  return {
    screen: members.screen.includes(id) ? members.screen : [...members.screen, id],
    added: state === "idle" && !members.added.includes(id) ? [...members.added, id] : members.added,
    removed: members.removed.filter((member) => member.id !== id),
  };
}

export function removeFromScreen(
  members: ScreenMembers,
  id: number,
  state: AttentionState,
): ScreenMembers {
  const others = members.removed.filter((member) => member.id !== id);
  return {
    screen: members.screen.filter((candidate) => candidate !== id),
    added: members.added.filter((candidate) => candidate !== id),
    removed: state === "idle" ? others : [...others, { id, state }],
  };
}

/** Finished and read, and nobody asked to keep it: what tidying up takes off. */
export function isTidyable(
  members: Pick<ScreenMembers, "added">,
  id: number,
  state: AttentionState,
  isPinned: boolean,
): boolean {
  return state === "idle" && !isPinned && !members.added.includes(id);
}

/**
 * `ids` with those of `back` in the places they had in `before`: each one after
 * the nearest of its former neighbours still there. The others don't move.
 */
export function putBackInPlace(
  ids: readonly number[],
  before: readonly number[],
  back: readonly number[],
): readonly number[] {
  const next = [...ids];
  before.forEach((id, index) => {
    if (!back.includes(id) || next.includes(id)) return;
    const neighbour = before.slice(0, index).findLast((other) => next.includes(other));
    next.splice(neighbour === undefined ? 0 : next.indexOf(neighbour) + 1, 0, id);
  });
  return next;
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
