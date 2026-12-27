import { useCallback, useState } from "react";
import type { MachinePairingCode, MeshNode } from "@/api/generated";

/**
 * A machine code made here, and the moment it stops working on the local
 * clock. It outlives the dialog and the page (`useKeptCode`): the service
 * keeps one code at a time, so reopening the dialog shows the same code
 * instead of making one that would invalidate the code already handed out.
 */
export interface MintedCode {
  pairing: MachinePairingCode;
  expiresAt: number;
  /**
   * Machines not paired with this code: those listed when it was made, and
   * those paired since through "Join a machine". `null` when the list was not
   * read yet.
   */
  knownIds: ReadonlySet<string> | null;
}

/**
 * The machine that joined with the code: one listed now and unknown when it
 * was made. The service does not say which code a machine used, so a machine
 * introduced by another one meanwhile reads the same; that window is the
 * code's ten minutes.
 */
export function joinedWith(minted: MintedCode, nodes: readonly MeshNode[]): MeshNode | undefined {
  const known = minted.knownIds;
  if (!known) return undefined;
  return nodes.find((node) => !node.is_self && !known.has(node.id));
}

/** The code can still be handed out: not expired, and no machine joined with it. */
export function isWaiting(minted: MintedCode | null, nodes: readonly MeshNode[]): boolean {
  return minted !== null && minted.expiresAt > Date.now() && !joinedWith(minted, nodes);
}

/** `minted` with `id` paired by another route, so its arrival does not read as the code used. */
export function withKnownId(minted: MintedCode, id: string): MintedCode {
  if (!minted.knownIds || minted.knownIds.has(id)) return minted;
  return { ...minted, knownIds: new Set([...minted.knownIds, id]) };
}

/** The code made here last, for the app's lifetime rather than a page's. */
let kept: MintedCode | null = null;
/** Machines paired through "Join a machine" in this app, never joined with a code made here. */
const joinedHere = new Set<string>();

/**
 * The kept code, `keep` for a code just made, and `notePaired` for a machine
 * paired through "Join a machine", which no code made here was used for.
 */
export function useKeptCode(): {
  minted: MintedCode | null;
  keep: (minted: MintedCode) => void;
  notePaired: (id: string) => void;
} {
  const [minted, setMinted] = useState(() => kept);
  const keep = useCallback((next: MintedCode) => {
    // The list read for `knownIds` may predate a join made just before.
    kept = next.knownIds ? { ...next, knownIds: new Set([...next.knownIds, ...joinedHere]) } : next;
    setMinted(kept);
  }, []);
  const notePaired = useCallback((id: string) => {
    joinedHere.add(id);
    if (!kept) return;
    kept = withKnownId(kept, id);
    setMinted(kept);
  }, []);
  return { minted, keep, notePaired };
}
