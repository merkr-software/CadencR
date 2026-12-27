import { useCallback, useSyncExternalStore } from "react";

/** A value that outlives the components that show it. */
export class Shared<T> {
  private readonly listeners = new Set<() => void>();

  constructor(private value: T) {}

  readonly get = (): T => this.value;

  readonly set = (value: T): void => {
    this.value = value;
    this.listeners.forEach((listener) => listener());
  };

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

export const useShared = <T>(shared: Shared<T>): T =>
  useSyncExternalStore(shared.subscribe, shared.get);

/**
 * A state kept by name as long as the page is open: whoever leaves and comes
 * back finds it as it is now, even when it changed meanwhile. The last item
 * reads it at once, without waiting for a render.
 */
export function keptByName<T>(initial: T): (name: string) => [T, (value: T) => void, () => T] {
  const all = new Map<string, Shared<T>>();
  const of = (name: string): Shared<T> => {
    const known = all.get(name);
    if (known) return known;
    const made = new Shared(initial);
    all.set(name, made);
    return made;
  };
  return function useKept(name) {
    const value = useShared(of(name));
    const set = useCallback((next: T) => of(name).set(next), [name]);
    const get = useCallback(() => of(name).get(), [name]);
    return [value, set, get];
  };
}
